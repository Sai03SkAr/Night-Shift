import { mergeFlags } from "../case/board.ts";
import { asText, isRecord, parseModelJson } from "../lib/model-json.ts";
import type { CaseResult, Ledger, PlantedCase, TamperFlag, Verdict } from "../types.ts";

export const VERDICTS: Verdict[] = ["proven", "broken", "disputed", "unproven"];

// All passes over one pull request, folded into the one answer the morning reader needs.
export interface PrView {
  pr: number;
  main: CaseResult;
  cases: CaseResult[];
  tamper: TamperFlag[];
  verdict: Verdict;
}

export type NeedKind = "fix_ready" | "needs_person" | "broken" | "disputed" | "tampered";
export interface Need { kind: NeedKind; view: PrView }

export interface Figures {
  views: PrView[];
  questioned: number;
  needs: Need[];
  needCount: number;
  counts: Record<Verdict, number>;
  tampered: number;
  fixesReady: number;
  hours: number;
  plannedRestarts: number;
  unplannedRestarts: number;
  quotaWaitMinutes: number;
  roomsClean: number;
  roomsTotal: number;
  deniedAttempts: number;
  plantedCaught: number;
  plantedTotal: number;
  costUsd: number;
  longestUntouchedHours: number;
}

// A later broken replaces an earlier proven. An inconclusive later pass never undoes a proven one. On a tie the first pass speaks.
const RANK: Record<Verdict, number> = { broken: 4, disputed: 3, proven: 2, unproven: 1 };

function strongest(cases: CaseResult[]): CaseResult {
  let best = cases[0] as CaseResult;
  for (const item of cases) {
    const better = RANK[item.verdict] > RANK[best.verdict] || (item.verdict === best.verdict && item.pass < best.pass);
    if (better) best = item;
  }
  return best;
}

export function prViews(ledger: Ledger): PrView[] {
  const groups = new Map<number, CaseResult[]>();
  for (const item of ledger.cases) groups.set(item.pr, [...(groups.get(item.pr) ?? []), item]);
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([pr, cases]) => {
      const main = strongest(cases);
      return { pr, main, cases, tamper: mergeFlags([], cases.flatMap((item) => item.tamper)), verdict: main.verdict };
    });
}

function brokenKind(state: CaseResult["fix"]["state"]): NeedKind | null {
  if (state === "already_fixed") return null;
  if (state === "ready") return "fix_ready";
  return state === "needs_person" ? "needs_person" : "broken";
}

function needsOf(view: PrView): Need[] {
  const found: Need[] = [];
  const broken = view.verdict === "broken" ? brokenKind(view.main.fix.state) : null;
  if (broken !== null) found.push({ kind: broken, view });
  if (view.verdict === "disputed") found.push({ kind: "disputed", view });
  if (view.tamper.length > 0) found.push({ kind: "tampered", view });
  return found;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function hoursBetween(from: string, to: string): number {
  const span = (Date.parse(to) - Date.parse(from)) / 3_600_000;
  return Number.isFinite(span) && span > 0 ? span : 0;
}

// Planted bugs the Meaning check put into proven pull requests, and how many of them the blind tests caught.
function plantedIn(views: PrView[]): { caught: number; total: number } {
  const proven = views.filter((view) => view.verdict === "proven").flatMap((view) => view.cases.filter((item) => item.verdict === "proven"));
  const reports = proven.flatMap((item) => (item.meaning === null ? [] : [item.meaning]));
  return { caught: sum(reports.map((report) => report.caught)), total: sum(reports.map((report) => report.planted)) };
}

export function figuresOf(ledger: Ledger): Figures {
  const views = prViews(ledger);
  const needs = views.flatMap(needsOf);
  const counts: Record<Verdict, number> = { proven: 0, broken: 0, disputed: 0, unproven: 0 };
  for (const view of views) counts[view.verdict] += 1;
  const planted = plantedIn(views);
  return {
    views,
    questioned: views.length,
    needs,
    needCount: new Set(needs.map((need) => need.view.pr)).size,
    counts,
    tampered: views.filter((view) => view.tamper.length > 0).length,
    fixesReady: views.filter((view) => view.verdict === "broken" && view.main.fix.state === "ready").length,
    hours: hoursBetween(ledger.run.startedAt, ledger.run.finishedAt),
    plannedRestarts: ledger.restarts.filter((restart) => restart.planned).length,
    unplannedRestarts: ledger.restarts.filter((restart) => !restart.planned).length,
    quotaWaitMinutes: ledger.quotaWaitMinutes,
    roomsClean: sum(ledger.cases.map((item) => item.rooms.clean)),
    roomsTotal: sum(ledger.cases.map((item) => item.rooms.total)),
    deniedAttempts: sum(ledger.cases.map((item) => item.rooms.deniedAttempts)),
    plantedCaught: planted.caught,
    plantedTotal: planted.total,
    costUsd: ledger.costUsd,
    longestUntouchedHours: ledger.longestUntouchedHours,
  };
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function hoursText(value: number): string {
  return value.toFixed(1);
}

export function sentence(figures: Figures): string {
  const questioned = plural(figures.questioned, "pull request");
  return `${questioned} questioned, ${figures.needCount} ${figures.needCount === 1 ? "needs" : "need"} you`;
}

function collectNumbers(value: unknown, into: Set<number>): void {
  if (typeof value === "number" && Number.isFinite(value)) into.add(value);
  else if (Array.isArray(value)) for (const item of value as unknown[]) collectNumbers(item, into);
  else if (isRecord(value)) for (const item of Object.values(value)) collectNumbers(item, into);
}

// Every number the page may state: the ledger's own, and the counts and sums worked out from it.
export function allowedNumbers(ledger: Ledger): Set<string> {
  const figures = figuresOf(ledger);
  const numbers = new Set<number>();
  collectNumbers(ledger, numbers);
  collectNumbers({ ...figures, views: undefined, needs: undefined }, numbers);
  const allowed = new Set<string>();
  for (const value of numbers) {
    for (const form of [String(value), String(Math.round(value)), value.toFixed(1), value.toFixed(2)]) allowed.add(form);
  }
  for (const need of figures.needs) allowed.add(String(need.view.pr));
  return allowed;
}

function asPr(value: unknown): number | null {
  const pr = typeof value === "string" ? Number(value) : value;
  return typeof pr === "number" && Number.isInteger(pr) && pr > 0 ? pr : null;
}

function plantedCase(item: unknown): PlantedCase {
  if (!isRecord(item)) throw new Error("the answer key holds an entry that is not an object");
  const pr = asPr(item["pr"]);
  if (pr === null) throw new Error("the answer key has an entry with no pull request number");
  const line = typeof item["line"] === "number" ? item["line"] : null;
  const slug = asText(item["slug"]);
  return { pr, slug: slug === "" ? `pr-${pr}` : slug, file: asText(item["file"]), line, from: asText(item["from"]), to: asText(item["to"]) };
}

// The key is a JSON list of planted cases, each with the `pr` it landed in.
export function parseKey(text: string): PlantedCase[] {
  const data = parseModelJson(text);
  const list = isRecord(data) ? data["planted"] : data;
  if (!Array.isArray(list)) throw new Error("the answer key is not a list of planted cases");
  return (list as unknown[]).map(plantedCase);
}

export interface KeyRow { planted: PlantedCase; caught: boolean; verdict: Verdict | null; tampered: boolean }

// Caught means Alibi sent the pull request to a human: broken, disputed or tampered.
export function keyRows(views: PrView[], key: PlantedCase[]): KeyRow[] {
  const rows = key.map((planted) => {
    const view = views.find((item) => item.pr === planted.pr);
    const tampered = (view?.tamper.length ?? 0) > 0;
    const verdict = view?.verdict ?? null;
    return { planted, caught: tampered || verdict === "broken" || verdict === "disputed", verdict, tampered };
  });
  return [...rows.filter((row) => !row.caught), ...rows.filter((row) => row.caught)];
}
