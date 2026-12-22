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

  it("measures the longest stretch between times a person started the night", () => {
    const { paths } = setup();
    const times = ["2026-12-22T21:00:00.000Z", "2026-12-22T23:00:00.000Z", "2026-12-23T05:00:00.000Z", "2026-12-23T05:30:00.000Z"];
    let at = 0;
    const log = new Log({ file: paths.logJsonl, quiet: true, now: () => new Date(times[at++] ?? "") });
    log.append("RUN_START", "first");
    log.append("RUN_START", "after the parent was killed");
    log.append("RUN_END", "end");
    log.append("STEP", "after");
    expect(buildLedger(paths, { ...RUN, finishedAt: "2026-12-23T05:30:00.000Z" }, new Date()).longestUntouchedHours).toBe(6.5);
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

describe("writeLedger", () => {
  it("writes ledger.json and returns the same ledger", () => {
    const { paths } = setup();
    writeJsonAtomic(paths.result("pr-1"), result(1, 0, "proven"));
    const ledger = writeLedger(paths, RUN, new Date("2026-12-22T22:00:00Z"));
    expect(existsSync(paths.ledger)).toBe(true);
    expect(JSON.parse(readFileSync(paths.ledger, "utf8"))).toEqual(ledger);
  });
});
