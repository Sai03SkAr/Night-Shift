import { readFileSync, readdirSync } from "node:fs";
import { readJson, writeJsonAtomic } from "./lib/files.ts";
import type { LogEntry } from "./lib/log.ts";
import { isCaseId } from "./lib/paths.ts";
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

// The heartbeat is every 5 minutes, so a longer silence in the log means the program or the computer was not running.
export const SILENCE_MS = 15 * 60_000;
const HUNDREDTH_HOUR_MS = 36_000;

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
  for (const name of names.filter(isCaseId)) {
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

// What the Clerk cost is logged on its own line, so a rebuilt ledger still counts it.
function clerkCost(entries: LogEntry[]): number {
  let total = 0;
  for (const entry of entries) {
    const cost = entry.event === "STEP" && entry.step === "clerk" ? entry.data?.["costUsd"] : undefined;
    if (typeof cost === "number") total += cost;
  }
  return total;
}

// A person starts the night, or starts it again after the parent itself was killed. From that RUN_START until the last log line before the
// next one, nobody touched it, except that a silence longer than the heartbeat cuts the stretch in two: the program was not running.
// A shift that died and was restarted by the parent changes nothing. Rounded down, so the figure is never too high.
function untouchedHours(entries: LogEntry[]): number {
  let longest = 0;
  let start: number | null = null;
  let last = 0;
  const close = (): void => {
    if (start !== null) longest = Math.max(longest, last - start);
  };
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    if (Number.isNaN(at)) continue;
    if (entry.event === "RUN_START" || (start !== null && at - last > SILENCE_MS)) {
      close();
      start = at;
      last = at;
    } else if (start !== null) {
      last = Math.max(last, at);
    }
  }
  close();
  return Math.floor(longest / HUNDREDTH_HOUR_MS) / 100;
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
    costUsd: Math.round((cases.reduce((sum, result) => sum + result.costUsd, 0) + clerkCost(entries)) * 1_000_000) / 1_000_000,
    longestUntouchedHours: untouchedHours(entries),
  };
}

export function writeLedger(paths: RunPaths, run: RunFile, now: Date): Ledger {
  const ledger = buildLedger(paths, run, now);
  writeJsonAtomic(paths.ledger, ledger);
  return ledger;
}
