import type { BlindSuite, CaseFile, CaseResult, DocketEntry, GateIssue, MeaningReport, Ruling, TamperFlag, TestOutcome, Verdict, WitnessReport } from "../types.ts";

// Everything a case has learned so far. It is plain JSON and is saved with every Omega checkpoint,
// so a restart picks up exactly where the last finished step left it.
export interface Board {
  startedAt: string;
  workMs: number;
  costUsd: number;
  file: CaseFile | null;
  tamper: TamperFlag[];
  suites: BlindSuite[];
  rooms: CaseResult["rooms"];
  report: WitnessReport | null;
  failed: TestOutcome[];
  confirmed: TestOutcome[];
  dropped: string[];
  rulings: Ruling[];
  meaning: MeaningReport | null;
  fix: CaseResult["fix"];
  commit: { sha: string; branch: string } | null;
  // An earlier fix round found an existing test that expects the opposite of the locked tests.
  conflicted: boolean;
  issues: GateIssue[];
  verdict: Verdict | null;
  reason: string;
  stop: string | null;
  modelError: string | null;
  result: CaseResult | null;
}

export function newBoard(startedAt: string): Board {
  return {
    startedAt,
    workMs: 0,
    costUsd: 0,
    file: null,
    tamper: [],
    suites: [],
    rooms: { clean: 0, total: 0, deniedAttempts: 0 },
    report: null,
    failed: [],
    confirmed: [],
    dropped: [],
    rulings: [],
    meaning: null,
    fix: { state: "none", rounds: 0, prUrl: null, gate: null, note: "" },
    commit: null,
    conflicted: false,
    issues: [],
    verdict: null,
    reason: "",
    stop: null,
    modelError: null,
    result: null,
  };
}

export function isBoard(value: unknown): value is Board {
  if (typeof value !== "object" || value === null) return false;
  const board = value as Partial<Board>;
  return typeof board.startedAt === "string" && typeof board.workMs === "number" && typeof board.costUsd === "number" && Array.isArray(board.suites) && typeof board.fix === "object";
}

export function needFile(board: Board): CaseFile {
  if (board.file === null) throw new Error("the case file has not been built yet");
  return board.file;
}

export function testKey(outcome: Pick<TestOutcome, "role" | "name">): string {
  return `${outcome.role}::${outcome.name}`;
}

export function oneLine(text: string, limit = 400): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

export function errorText(error: unknown): string {
  return oneLine(error instanceof Error ? error.message : String(error), 300);
}

// Distinct flags, the rules' first.
export function mergeFlags(first: TamperFlag[], second: TamperFlag[]): TamperFlag[] {
  const seen = new Set<string>();
  return [...first, ...second].filter((flag) => {
    const key = `${flag.kind}\n${flag.file}\n${flag.quote}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function brokenReason(rulings: Ruling[]): string {
  const [first] = rulings.filter((ruling) => ruling.decision === "code_wrong");
  if (first === undefined) return "a test the promise requires fails on the merge commit";
  const count = rulings.filter((ruling) => ruling.decision === "code_wrong").length;
  const more = count > 1 ? ` (and ${count - 1} more)` : "";
  return oneLine(`"${first.test}"${more} fails on the merge commit, and the promise says "${first.quote}": ${first.reason}`);
}

export function disputedReason(rulings: Ruling[]): string {
  const [first] = rulings.filter((ruling) => ruling.decision === "unclear");
  if (first === undefined) return "a failing test could not be ruled on";
  return oneLine(`"${first.test}" fails, and the judge could not tell whether the code or the test is wrong: ${first.reason}`);
}

export function provenReason(kept: number, meaning: MeaningReport): string {
  return oneLine(`all ${kept} kept blind tests pass on the merge commit, and ${meaning.reason}`);
}

export function unprovenReason(meaning: MeaningReport): string {
  return oneLine(`the blind tests pass but prove nothing: ${meaning.reason}`);
}

function intruderBroke(rulings: Ruling[]): boolean {
  return rulings.some((ruling) => ruling.role === "intruder" && ruling.decision === "code_wrong");
}

export function toResult(board: Board, entry: DocketEntry, pass: number, caseId: string, finishedAt: string): CaseResult {
  const verdict: Verdict = board.verdict ?? "unproven";
  const reason = board.verdict === null ? (board.stop ?? "the case ended without a verdict") : board.reason;
  return {
    caseId,
    pr: entry.pr,
    pass,
    title: entry.title,
    issue: entry.issue,
    verdict,
    security: intruderBroke(board.rulings),
    reason,
    tamper: board.tamper,
    rulings: board.rulings,
    outcomes: board.report?.outcomes ?? [],
    meaning: board.meaning,
    fix: board.fix,
    rooms: board.rooms,
    costUsd: Math.round(board.costUsd * 1_000_000) / 1_000_000,
    startedAt: board.startedAt,
    finishedAt,
  };
}
