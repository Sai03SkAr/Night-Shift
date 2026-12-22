import { verdictsByPr } from "./ledger.ts";
import { caseIdFor } from "./roles/docket.ts";
import type { CaseResult, DocketEntry } from "./types.ts";

export const MINUTE = 60_000;
// No new case starts this close to the end of the night.
export const LAST_START_MS = 15 * MINUTE;
export const IDLE_WAIT_MS = 5 * MINUTE;
export const FIRST_PASS_DONE = "the first pass is finished";

export interface QueueState {
  // The frozen docket plus every pull request added after it froze.
  docket: DocketEntry[];
  results: CaseResult[];
  // Case ids that have a checkpoint but no result: the shift died in the middle of them.
  open: string[];
  startedAtMs: number;
  nowMs: number;
  endsAtMs: number;
  costUsd: number;
  maxUsd: number;
  limit: number | null;
  once: boolean;
}

export type Work =
  | { kind: "case"; entry: DocketEntry; pass: number; resumed: boolean }
  | { kind: "wait"; ms: number; paced?: true }
  | { kind: "done"; reason: string };

const CASE_ID = /^pr-(\d+)(?:-x(\d+))?$/;

export function parseCaseId(caseId: string): { pr: number; pass: number } | null {
  const found = CASE_ID.exec(caseId);
  if (found?.[1] === undefined) return null;
  return { pr: Number(found[1]), pass: found[2] === undefined ? 0 : Number(found[2]) };
}

function byMergeTime(a: DocketEntry, b: DocketEntry): number {
  return a.mergedAt.localeCompare(b.mergedAt) || a.pr - b.pr;
}

function finishedIds(results: CaseResult[]): Set<string> {
  return new Set(results.map((result) => result.caseId));
}

function openCase(state: QueueState): Work | null {
  const done = finishedIds(state.results);
  for (const caseId of state.open) {
    const parsed = parseCaseId(caseId);
    const entry = parsed === null ? undefined : state.docket.find((item) => item.pr === parsed.pr);
    if (parsed !== null && entry !== undefined && !done.has(caseId)) return { kind: "case", entry, pass: parsed.pass, resumed: true };
  }
  return null;
}

function firstPass(state: QueueState): DocketEntry | undefined {
  const done = finishedIds(state.results);
  return state.docket.toSorted(byMergeTime).find((entry) => !done.has(caseIdFor(entry.pr, 0)));
}

// A proven pull request is questioned again, the least questioned first and the oldest merge first.
function crossExamination(state: QueueState): Work | null {
  const verdicts = verdictsByPr(state.results);
  const passes = new Map<number, number>();
  for (const result of state.results) passes.set(result.pr, Math.max(passes.get(result.pr) ?? 0, result.pass + 1));
  const candidates = state.docket
    .filter((entry) => verdicts.get(entry.pr) === "proven" && passes.has(entry.pr))
    .toSorted((a, b) => (passes.get(a.pr) ?? 0) - (passes.get(b.pr) ?? 0) || byMergeTime(a, b));
  const [entry] = candidates;
  return entry === undefined ? null : { kind: "case", entry, pass: passes.get(entry.pr) ?? 1, resumed: false };
}

function stopReason(state: QueueState): string | null {
  if (state.nowMs >= state.endsAtMs) return "the night is over";
  if (state.costUsd >= state.maxUsd) return `the budget of ${state.maxUsd} dollars is used up`;
  if (state.limit !== null && state.results.length >= state.limit) return `the limit of ${state.limit} cases is reached`;
  return null;
}

// Cross-examinations alone would use up the budget in a few hours, so the spend may not run ahead of the night.
function aheadOfPace(state: QueueState): boolean {
  const night = state.endsAtMs - state.startedAtMs;
  return night > 0 && state.costUsd > (state.maxUsd * (state.nowMs - state.startedAtMs)) / night;
}

// What to do next, as a function of the docket, the results, the clock and the spend.
export function nextWork(state: QueueState): Work {
  const resumed = openCase(state);
  const stop = stopReason(state);
  if (stop !== null && (resumed === null || state.nowMs >= state.endsAtMs || state.costUsd >= state.maxUsd)) return { kind: "done", reason: stop };
  if (resumed !== null) return resumed;
  if (state.endsAtMs - state.nowMs <= LAST_START_MS) return { kind: "done", reason: "less than 15 minutes are left, so no new case starts" };
  const first = firstPass(state);
  if (first !== undefined) return { kind: "case", entry: first, pass: 0, resumed: false };
  if (state.once) return { kind: "done", reason: FIRST_PASS_DONE };
  const cross = crossExamination(state);
  const paced = cross !== null && aheadOfPace(state);
  if (cross !== null && !paced) return cross;
  const wake = state.nowMs + IDLE_WAIT_MS;
  if (state.endsAtMs - wake <= LAST_START_MS) return { kind: "done", reason: "there is nothing left to do before the night ends" };
  return { kind: "wait", ms: IDLE_WAIT_MS, ...(paced && { paced }) };
}
