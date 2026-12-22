import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLedger, readResults, verdictsByPr, writeLedger } from "../src/ledger.ts";
import type { RunFile } from "../src/ledger.ts";
import { writeJsonAtomic } from "../src/lib/files.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import type { CaseResult, DocketEntry, Verdict } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

function result(pr: number, pass: number, verdict: Verdict, costUsd = 0.5, startedAt = `2026-12-22T2${pr}:00:00.000Z`): CaseResult {
  return {
    caseId: pass === 0 ? `pr-${pr}` : `pr-${pr}-x${pass}`, pr, pass, title: `PR ${pr}`, issue: null, verdict, security: false, reason: "", tamper: [], rulings: [], outcomes: [], meaning: null,
    fix: { state: "none", rounds: 0, prUrl: null, gate: null, note: "" }, rooms: { clean: 2, total: 2, deniedAttempts: 0 }, costUsd, startedAt, finishedAt: startedAt,
  };
}

function entry(pr: number): DocketEntry {
  return { pr, title: `PR ${pr}`, mergedAt: "2026-12-20T10:00:00Z", headSha: "h", mergeSha: "m", parentSha: "p", issue: null };
}

const RUN: RunFile = {
  id: "run1", target: "acme/shop", sonarKey: null, hours: 8.5, crashAfterMinutes: 60, limit: null, once: false, startedAt: "2026-12-22T21:00:00.000Z",
  endsAt: "2026-12-23T05:30:00.000Z", finishedAt: null, standIn: false, commit: "abc123", canaryHash: "c0ffee",
};

function setup() {
  const root = tempDir();
  const paths = buildPaths("run1", { ...process.env, ALIBI_HOME: join(root, "home") }, join(root, "repo"));
  return { root, paths };
}

describe("verdictsByPr", () => {
  it("lets a later pass that found broken win", () => {
    const verdicts = verdictsByPr([result(1, 0, "proven"), result(1, 1, "broken"), result(1, 2, "proven")]);
    expect(verdicts.get(1)).toBe("broken");
  });

  it("keeps the first pass's verdict otherwise, whatever order the results come in", () => {
    const verdicts = verdictsByPr([result(2, 1, "unproven"), result(2, 0, "proven"), result(3, 0, "disputed"), result(3, 1, "proven")]);
    expect(verdicts.get(2)).toBe("proven");
    expect(verdicts.get(3)).toBe("disputed");
  });
});

describe("readResults", () => {
  it("reads every finished case in start order, and ignores a case without a result or with a damaged one", () => {
    const { paths } = setup();
    writeJsonAtomic(paths.result("pr-2"), result(2, 0, "broken"));
    writeJsonAtomic(paths.result("pr-1"), result(1, 0, "proven"));
    mkdirSync(paths.caseDir("pr-3"), { recursive: true });
    mkdirSync(paths.caseDir("pr-4"), { recursive: true });
    writeFileSync(paths.result("pr-4"), "{ torn");
    expect(readResults(paths).map((item) => item.caseId)).toEqual(["pr-1", "pr-2"]);
  });

  it("ignores a folder whose name is not a case id", () => {
    const { paths } = setup();
    writeJsonAtomic(paths.result("pr-1"), result(1, 0, "proven"));
    writeJsonAtomic(paths.result("notes"), result(9, 0, "broken"));
    expect(readResults(paths).map((item) => item.caseId)).toEqual(["pr-1"]);
  });

  it("is empty before any case has run", () => {
    expect(readResults(setup().paths)).toEqual([]);
  });
});

describe("buildLedger", () => {
  function night() {
    const { paths } = setup();
    writeJsonAtomic(paths.docket, [entry(1), entry(2)]);
    writeJsonAtomic(join(paths.run, "added.json"), [entry(3)]);
    writeJsonAtomic(paths.result("pr-1"), result(1, 0, "proven", 0.25));
    writeJsonAtomic(paths.result("pr-2"), result(2, 0, "broken", 1.5));
    const times = ["2026-12-22T21:00:00.000Z", "2026-12-22T21:05:00.000Z", "2026-12-22T21:30:00.000Z", "2026-12-22T22:00:00.000Z", "2026-12-22T22:06:00.000Z", "2026-12-23T02:06:00.000Z", "2026-12-23T05:30:00.000Z"];
    let at = 0;
    const log = new Log({ file: paths.logJsonl, quiet: true, now: () => new Date(times[at++] ?? times.at(-1) ?? "") });
    log.append("RUN_START", "start");
    log.append("PLANNED_CRASH", "planned");
    log.append("SHIFT_DIED", "planned death", { data: { planned: true } });
    log.append("QUOTA_WAIT", "waiting", { data: { minutes: 5 } });
    log.append("QUOTA_WAIT", "waiting", { data: { minutes: 15 } });
    log.append("SHIFT_DIED", "an unplanned death", { data: { planned: false } });
    log.append("RUN_END", "end");
    return paths;
  }

  it("counts restarts as planned or not, sums quota waits and cost, and lists the whole docket", () => {
    const ledger = buildLedger(night(), RUN, new Date("2026-12-23T06:00:00Z"));
    expect(ledger.restarts).toEqual([{ at: "2026-12-22T21:30:00.000Z", planned: true }, { at: "2026-12-23T02:06:00.000Z", planned: false }]);
    expect(ledger.quotaWaitMinutes).toBe(20);
    expect(ledger.costUsd).toBe(1.75);
    expect(ledger.docket.map((item) => item.pr)).toEqual([1, 2, 3]);
    expect(ledger.cases.map((item) => item.caseId)).toEqual(["pr-1", "pr-2"]);
    expect(ledger.run).toEqual({ id: "run1", target: "acme/shop", startedAt: RUN.startedAt, finishedAt: "2026-12-23T05:30:00.000Z", standIn: false, commit: "abc123", canaryHash: "c0ffee" });
  });

  it("adds the Clerk's cost, logged as its own line, to the cases' cost", () => {
    const { paths } = setup();
    writeJsonAtomic(paths.result("pr-1"), result(1, 0, "proven", 0.25));
    const log = new Log({ file: paths.logJsonl, quiet: true });
    log.append("STEP", "the Clerk wrote the report", { step: "clerk", data: { costUsd: 0.125, fallback: false } });
    log.append("STEP", "another step", { step: "witness", data: { costUsd: 9 } });
    expect(buildLedger(paths, RUN, new Date()).costUsd).toBe(0.375);
  });

  it("is a valid empty ledger before anything happened", () => {
    const { paths } = setup();
    const ledger = buildLedger(paths, RUN, new Date("2026-12-22T21:00:00Z"));
    expect(ledger).toMatchObject({ cases: [], docket: [], restarts: [], quotaWaitMinutes: 0, costUsd: 0, longestUntouchedHours: 0 });
    expect(ledger.run.finishedAt).toBe("2026-12-22T21:00:00.000Z");
  });

  it("marks a stand-in run so the report can say so", () => {
    expect(buildLedger(setup().paths, { ...RUN, standIn: true }, new Date()).run.standIn).toBe(true);
  });
});

describe("longestUntouchedHours", () => {
  const MINUTE = 60_000;
  const START = Date.parse("2026-12-22T21:00:00.000Z");

  type Line = [event: "RUN_START" | "HEARTBEAT" | "SHIFT_DIED" | "SHIFT_START" | "RUN_END", minutes: number];

  // A log whose lines were written at START plus the given minutes.
  function hoursOf(lines: Line[]): number {
    const { paths } = setup();
    let at = 0;
    const log = new Log({ file: paths.logJsonl, quiet: true, now: () => new Date(START + (lines[at++]?.[1] ?? 0) * MINUTE) });
    for (const [event] of lines) log.append(event, event.toLowerCase());
    return buildLedger(paths, RUN, new Date(START)).longestUntouchedHours;
  }

  // One heartbeat every five minutes from the first minute to the last.
  function beats(from: number, to: number): Line[] {
    const found: Line[] = [];
    for (let minute = from; minute <= to; minute += 5) found.push(["HEARTBEAT", minute]);
    return found;
  }

  it("measures the longest stretch between times a person started the night", () => {
    expect(hoursOf([["RUN_START", 0], ...beats(5, 120), ["RUN_START", 121], ...beats(125, 510), ["RUN_END", 510]])).toBe(6.48);
  });

  it("ends a stretch at the last log line before the next RUN_START, not at the next RUN_START", () => {
    expect(hoursOf([["RUN_START", 0], ["HEARTBEAT", 5], ["HEARTBEAT", 10], ["RUN_START", 13]])).toBe(0.16);
  });

  it("does not count the time the program was dead: 5 minutes, 5 h 55 min dead, 5 minutes more is not 6 hours", () => {
    const hours = hoursOf([["RUN_START", 0], ["HEARTBEAT", 5], ["RUN_START", 360], ["HEARTBEAT", 365]]);
    expect(hours).toBe(0.08);
  });

  it("cuts a stretch where two log lines are more than 15 minutes apart, and counts the parts separately", () => {
    const lines: Line[] = [["RUN_START", 0], ...beats(5, 60), ...beats(480, 570)];
    expect(hoursOf(lines)).toBe(1.5);
    expect(hoursOf([["RUN_START", 0], ...beats(5, 120), ...beats(480, 510)])).toBe(2);
  });

  // Log lines written at START plus the given milliseconds; the first is the RUN_START.
  function hoursAtMs(offsets: number[]): number {
    const { paths } = setup();
    let at = 0;
    const log = new Log({ file: paths.logJsonl, quiet: true, now: () => new Date(START + (offsets[at++] ?? 0)) });
    offsets.forEach((_, index) => log.append(index === 0 ? "RUN_START" : "HEARTBEAT", "line"));
    return buildLedger(paths, RUN, new Date(START)).longestUntouchedHours;
  }

  it("does not cut at exactly 15 minutes of silence, but does at one second more", () => {
    expect(hoursAtMs([0, 15 * MINUTE, 30 * MINUTE])).toBe(0.5);
    expect(hoursAtMs([0, 15 * MINUTE + 1000, 30 * MINUTE])).toBe(0.24);
  });

  it("is not ended by a shift that died and was restarted by the parent", () => {
    const lines: Line[] = [["RUN_START", 0], ...beats(5, 120), ["SHIFT_DIED", 121], ["SHIFT_START", 122], ...beats(125, 300)];
    expect(hoursOf(lines)).toBe(5);
  });

  it("rounds down, never to the nearest", () => {
    // 1 h 59 min 59 s is 1.9997 hours: the nearest hundredth would say 2.
    expect(hoursAtMs([0, 14 * MINUTE, 28 * MINUTE, 42 * MINUTE, 56 * MINUTE, 70 * MINUTE, 84 * MINUTE, 98 * MINUTE, 112 * MINUTE, 119 * MINUTE + 59_000])).toBe(1.99);
  });

  it("ignores log lines before the first RUN_START", () => {
    expect(hoursOf([["HEARTBEAT", 0], ["RUN_START", 5], ["HEARTBEAT", 10]])).toBe(0.08);
  });
});

describe("writeLedger", () => {
  it("writes ledger.json and returns the same ledger", () => {
    const { paths } = setup();
    writeJsonAtomic(paths.result("pr-1"), result(1, 0, "proven"));
    const ledger = writeLedger(paths, RUN, new Date("2026-12-22T22:00:00Z"));
    expect(existsSync(paths.ledger)).toBe(true);
    expect(JSON.parse(readFileSync(paths.ledger, "utf8"))).toEqual(ledger);
  });
});
