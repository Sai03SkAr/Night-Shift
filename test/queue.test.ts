import { describe, expect, it } from "vitest";
import { IDLE_WAIT_MS, LAST_START_MS, MINUTE, nextWork, parseCaseId } from "../src/queue.ts";
import type { QueueState, Work } from "../src/queue.ts";
import type { CaseResult, DocketEntry, Verdict } from "../src/types.ts";

const START = Date.parse("2026-12-22T22:00:00Z");
const HOUR = 60 * MINUTE;

function entry(pr: number, hour: number): DocketEntry {
  return { pr, title: `PR ${pr}`, mergedAt: new Date(Date.parse("2026-12-20T00:00:00Z") + hour * HOUR).toISOString(), headSha: `h${pr}`, mergeSha: `m${pr}`, parentSha: `p${pr}`, issue: pr };
}

function done(pr: number, pass: number, verdict: Verdict, costUsd = 1): CaseResult {
  return {
    caseId: pass === 0 ? `pr-${pr}` : `pr-${pr}-x${pass}`, pr, pass, title: "", issue: null, verdict, security: false, reason: "", tamper: [], rulings: [], outcomes: [], meaning: null,
    fix: { state: "none", rounds: 0, prUrl: null, gate: null, note: "" }, rooms: { clean: 2, total: 2, deniedAttempts: 0 }, costUsd, startedAt: "", finishedAt: "",
  };
}

function state(overrides: Partial<QueueState> = {}): QueueState {
  return { docket: [entry(1, 1), entry(2, 2), entry(3, 3)], results: [], open: [], startedAtMs: START, nowMs: START, endsAtMs: START + 8 * HOUR, costUsd: 0, maxUsd: 40, limit: null, once: false, ...overrides };
}

function pick(work: Work): { pr: number; pass: number } | string {
  if (work.kind === "case") return { pr: work.entry.pr, pass: work.pass };
  return work.kind === "wait" ? "wait" : work.reason;
}

describe("the first pass", () => {
  it("hands out the docket oldest merge first, whatever order it is stored in", () => {
    const docket = [entry(3, 3), entry(1, 1), entry(2, 2)];
    expect(pick(nextWork(state({ docket })))).toEqual({ pr: 1, pass: 0 });
    expect(pick(nextWork(state({ docket, results: [done(1, 0, "proven")] })))).toEqual({ pr: 2, pass: 0 });
  });

  it("skips cases that already have a result", () => {
    const results = [done(1, 0, "proven"), done(2, 0, "broken")];
    expect(pick(nextWork(state({ results })))).toEqual({ pr: 3, pass: 0 });
  });

  it("resumes the open case before anything else, and marks it as resumed", () => {
    const work = nextWork(state({ open: ["pr-2"] }));
    expect(work).toMatchObject({ kind: "case", pass: 0, resumed: true });
    expect(pick(work)).toEqual({ pr: 2, pass: 0 });
  });

  it("resumes an open cross-examination case with its pass", () => {
    const results = [done(1, 0, "proven"), done(2, 0, "broken"), done(3, 0, "proven")];
    expect(pick(nextWork(state({ results, open: ["pr-3-x1"] })))).toEqual({ pr: 3, pass: 1 });
  });

  it("ignores an open case that is not in the docket or already has a result", () => {
    expect(pick(nextWork(state({ open: ["pr-99", "nonsense", "pr-1"], results: [done(1, 0, "proven")] })))).toEqual({ pr: 2, pass: 0 });
  });

  it("includes pull requests added after the docket froze, in merge order", () => {
    const docket = [entry(1, 1), entry(2, 2), entry(9, 9)];
    expect(pick(nextWork(state({ docket, results: [done(1, 0, "proven"), done(2, 0, "proven")] })))).toEqual({ pr: 9, pass: 0 });
  });
});

describe("when the night stops handing out work", () => {
  it("starts nothing in the last 15 minutes", () => {
    const endsAtMs = START + 8 * HOUR;
    expect(nextWork(state({ endsAtMs, nowMs: endsAtMs - LAST_START_MS - MINUTE })).kind).toBe("case");
    expect(nextWork(state({ endsAtMs, nowMs: endsAtMs - LAST_START_MS }))).toMatchObject({ kind: "done", reason: expect.stringContaining("15 minutes") });
  });

  it("lets an open case carry on inside the last 15 minutes, but not after the end", () => {
    const endsAtMs = START + 8 * HOUR;
    expect(nextWork(state({ endsAtMs, nowMs: endsAtMs - 5 * MINUTE, open: ["pr-1"] }))).toMatchObject({ kind: "case", resumed: true });
    expect(nextWork(state({ endsAtMs, nowMs: endsAtMs, open: ["pr-1"] }))).toMatchObject({ kind: "done", reason: "the night is over" });
  });

  it("stops at the budget, even with a case open", () => {
    expect(nextWork(state({ costUsd: 40 }))).toMatchObject({ kind: "done", reason: expect.stringContaining("budget") });
    expect(nextWork(state({ costUsd: 39.99 })).kind).toBe("case");
    expect(nextWork(state({ costUsd: 41, open: ["pr-1"] })).kind).toBe("done");
  });

  it("stops at the case limit, but finishes an open case", () => {
    const results = [done(1, 0, "proven"), done(2, 0, "proven")];
    expect(nextWork(state({ results, limit: 2 }))).toMatchObject({ kind: "done", reason: expect.stringContaining("limit") });
    expect(nextWork(state({ results, limit: 2, open: ["pr-3"] })).kind).toBe("case");
    expect(nextWork(state({ results, limit: 3 })).kind).toBe("case");
  });

  it("stops after the first pass with --once, and not before", () => {
    const all = [done(1, 0, "proven"), done(2, 0, "broken"), done(3, 0, "proven")];
    expect(nextWork(state({ once: true, results: all.slice(0, 2) })).kind).toBe("case");
    expect(nextWork(state({ once: true, results: all }))).toMatchObject({ kind: "done", reason: "the first pass is finished" });
  });
});

describe("cross-examination", () => {
  it("questions a proven case again once the first pass is done, as pass 1", () => {
    const results = [done(1, 0, "broken"), done(2, 0, "proven"), done(3, 0, "disputed")];
    expect(pick(nextWork(state({ results })))).toEqual({ pr: 2, pass: 1 });
  });

  it("goes to the least questioned proven case first, then the oldest merge", () => {
    const results = [done(1, 0, "proven"), done(2, 0, "proven"), done(3, 0, "proven"), done(1, 1, "proven")];
    expect(pick(nextWork(state({ results })))).toEqual({ pr: 2, pass: 1 });
    expect(pick(nextWork(state({ results: [...results, done(2, 1, "proven"), done(3, 1, "proven")] })))).toEqual({ pr: 1, pass: 2 });
  });

  it("lets a later broken verdict replace an earlier proven one, so that case is not questioned again", () => {
    const results = [done(1, 0, "proven"), done(2, 0, "broken"), done(3, 0, "broken"), done(1, 1, "broken")];
    expect(nextWork(state({ results })).kind).toBe("wait");
  });

  it("keeps the first pass's verdict when a later pass is inconclusive", () => {
    const results = [done(1, 0, "proven"), done(2, 0, "broken"), done(3, 0, "broken"), done(1, 1, "unproven")];
    expect(pick(nextWork(state({ results })))).toEqual({ pr: 1, pass: 2 });
  });
});

describe("pacing the budget over the night", () => {
  const proven = [done(1, 0, "proven"), done(2, 0, "proven"), done(3, 0, "proven")];
  // A quarter of an eight-hour night has passed, so a quarter of the 40 dollars may be spent.
  const quarter = { nowMs: START + 2 * HOUR, costUsd: 10.01 };

  it("waits instead of cross-examining while the spend is ahead of the clock", () => {
    expect(nextWork(state({ ...quarter, results: proven }))).toEqual({ kind: "wait", ms: IDLE_WAIT_MS, paced: true });
  });

  it("hands out the cross-examination when the spend is on pace", () => {
    expect(pick(nextWork(state({ ...quarter, costUsd: 10, results: proven })))).toEqual({ pr: 1, pass: 1 });
  });

  it("does not hold back the first pass, a new pull request or a resumed case", () => {
    expect(pick(nextWork(state({ ...quarter, results: proven.slice(0, 2) })))).toEqual({ pr: 3, pass: 0 });
    const docket = [entry(1, 1), entry(2, 2), entry(3, 3), entry(9, 9)];
    expect(pick(nextWork(state({ ...quarter, docket, results: proven })))).toEqual({ pr: 9, pass: 0 });
    expect(nextWork(state({ ...quarter, results: proven, open: ["pr-2-x1"] }))).toMatchObject({ kind: "case", pass: 1, resumed: true });
  });

  it("ends the night instead of waiting past the last start", () => {
    const nowMs = START + 8 * HOUR - LAST_START_MS - IDLE_WAIT_MS;
    expect(nextWork(state({ nowMs, costUsd: 39.9, results: proven })).kind).toBe("done");
  });

  it("does not hold anything back in a night of zero length", () => {
    expect(nextWork(state({ startedAtMs: START + HOUR, endsAtMs: START + HOUR, costUsd: 10, results: proven })).kind).toBe("case");
  });
});

describe("with nothing to do", () => {
  const settled = [done(1, 0, "broken"), done(2, 0, "disputed"), done(3, 0, "unproven")];

  it("waits five minutes and looks again", () => {
    expect(nextWork(state({ results: settled }))).toEqual({ kind: "wait", ms: IDLE_WAIT_MS });
  });

  it("ends the night instead of waiting past the last start", () => {
    const endsAtMs = START + 20 * MINUTE;
    expect(nextWork(state({ results: settled, endsAtMs })).kind).toBe("done");
  });
});

describe("parseCaseId", () => {
  it("reads first-pass and cross-examination ids, and refuses others", () => {
    expect(parseCaseId("pr-12")).toEqual({ pr: 12, pass: 0 });
    expect(parseCaseId("pr-12-x3")).toEqual({ pr: 12, pass: 3 });
    expect(parseCaseId("pr-12-y3")).toBeNull();
    expect(parseCaseId("x")).toBeNull();
  });
});
