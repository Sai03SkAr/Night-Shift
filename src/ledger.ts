import { readFileSync, readdirSync } from "node:fs";
import { readJson, writeJsonAtomic } from "./lib/files.ts";
import type { LogEntry } from "./lib/log.ts";
import type { RunPaths } from "./lib/paths.ts";
import type { CaseResult, DocketEntry, Ledger, Verdict } from "./types.ts";

// The settings of a night, written once by the parent as runs/<id>/run.json.
export interface RunFile {
  id: string;
  target: string;
  sonarKey: string | null;
  hours: number;
  crashAfterMinutes: number;
  limit: number | null;
  once: boolean;
  startedAt: string;
  endsAt: string;
  finishedAt: string | null;
  standIn: boolean;
  commit: string;
  canaryHash: string;
}

const HOUR_MS = 3_600_000;

export function readRunFile(paths: Pick<RunPaths, "runJson">): RunFile | undefined {
  return readJson<RunFile>(paths.runJson);
}

// For one pull request: a later pass that found it broken wins; otherwise the first pass's verdict stands.
export function verdictsByPr(results: CaseResult[]): Map<number, Verdict> {
  const byPr = new Map<number, CaseResult[]>();
  for (const result of results) byPr.set(result.pr, [...(byPr.get(result.pr) ?? []), result]);
  const verdicts = new Map<number, Verdict>();
  for (const [pr, list] of byPr) {
    const ordered = list.toSorted((a, b) => a.pass - b.pass);
    const first = ordered[0];
    if (first === undefined) continue;
    verdicts.set(pr, ordered.some((item) => item.verdict === "broken") ? "broken" : first.verdict);
  }
  return verdicts;
}

export function readResults(paths: Pick<RunPaths, "run" | "result">): CaseResult[] {
  let names: string[];
  try {
    names = readdirSync(`${paths.run}/cases`);
  } catch {
    return [];
  }
  const found: CaseResult[] = [];
  for (const name of names) {
    try {
      const result = readJson<CaseResult>(paths.result(name));
      if (result !== undefined) found.push(result);
    } catch {
      // A result that cannot be read is left out of the ledger; the case is simply not counted.
    }
  }
  return found.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt) || a.caseId.localeCompare(b.caseId));
}

export function readLog(file: string): LogEntry[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const entries: LogEntry[] = [];
  for (const line of text.split("\n")) {
    try {
      if (line !== "") entries.push(JSON.parse(line) as LogEntry);
    } catch {
      // A torn last line is cut off the next time the log is opened.
    }
  }
  return entries;
}

export function readDocket(paths: Pick<RunPaths, "docket" | "run">): DocketEntry[] {
  const frozen = readJson<DocketEntry[]>(paths.docket) ?? [];
  const added = readJson<DocketEntry[]>(`${paths.run}/added.json`) ?? [];
  return [...frozen, ...added];
}

function restartsOf(entries: LogEntry[]): Ledger["restarts"] {
  return entries.filter((entry) => entry.event === "SHIFT_DIED").map((entry) => ({ at: entry.at, planned: entry.data?.["planned"] === true }));
}

function quotaMinutes(entries: LogEntry[]): number {
  let total = 0;
  for (const entry of entries) {
    const minutes = entry.event === "QUOTA_WAIT" ? entry.data?.["minutes"] : undefined;
    if (typeof minutes === "number") total += minutes;
  }
  return total;
}

// A person starts the night, or starts it again after the parent itself was killed. The longest time between such touches is the untouched stretch.
function untouchedHours(entries: LogEntry[], endedAt: string): number {
  const touches = entries.filter((entry) => entry.event === "RUN_START").map((entry) => Date.parse(entry.at));
  const end = Date.parse(endedAt);
  let longest = 0;
  for (const [index, start] of touches.entries()) {
    const next = touches[index + 1] ?? end;
    longest = Math.max(longest, next - start);
  }
  return Math.round((longest / HOUR_MS) * 100) / 100;
}

export function buildLedger(paths: RunPaths, run: RunFile, now: Date): Ledger {
  const cases = readResults(paths);
  const entries = readLog(paths.logJsonl);
  const endedAt = run.finishedAt ?? entries.at(-1)?.at ?? now.toISOString();
  return {
    run: { id: run.id, target: run.target, startedAt: run.startedAt, finishedAt: endedAt, standIn: run.standIn, commit: run.commit, canaryHash: run.canaryHash },
    cases,
    docket: readDocket(paths),
    restarts: restartsOf(entries),
    quotaWaitMinutes: quotaMinutes(entries),
    costUsd: Math.round(cases.reduce((sum, result) => sum + result.costUsd, 0) * 1_000_000) / 1_000_000,
    longestUntouchedHours: untouchedHours(entries, endedAt),
  };
}

export function writeLedger(paths: RunPaths, run: RunFile, now: Date): Ledger {
  const ledger = buildLedger(paths, run, now);
  writeJsonAtomic(paths.ledger, ledger);
  return ledger;
}
