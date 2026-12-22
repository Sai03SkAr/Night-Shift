import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NightContext } from "../context.ts";
import { freshTree, removeTree } from "../lib/target.ts";
import type { BlindSuite, CaseFile, MeaningReport, WitnessReport } from "../types.ts";
import { runSuites, usableSuites } from "./witness.ts";

export interface AddedLine { file: string; line: number; text: string }
export interface Site { kind: string; start: number; end: number; replacement: string }
export interface Planted { file: string; line: number; kind: string; mutated: string }

export const MAX_PLANTED = 6;

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const SOURCE_FILE = /^src\/.+\.(?:ts|tsx|js|jsx|mjs|mts)$/;
const SKIPPED_LINE = /^\s*(?:import|export\s+type|export\s+interface|interface|type)\b/;
const REGEX_BEFORE = "(,=:[!&|?{};+-*%<>~^";
const FLIP: Record<string, string> = { "<": "<=", "<=": "<", ">": ">=", ">=": ">", "+": "-", "-": "+", "&&": "||", "||": "&&", true: "false", false: "true" };

// The lines a diff adds, with their line numbers in the new file.
export function addedLines(diff: string): AddedLine[] {
  const added: AddedLine[] = [];
  let file: string | null = null;
  let line = 0;
  let inHunk = false;
  for (const text of diff.split("\n")) {
    const hunk = HUNK.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      inHunk = true;
    } else if (text.startsWith("diff --git ")) {
      inHunk = false;
    } else if (!inHunk && text.startsWith("+++ ")) {
      file = text.startsWith("+++ b/") ? text.slice(6) : null;
    } else if (inHunk && text.startsWith("+") && file !== null) {
      added.push({ file, line, text: text.slice(1) });
      line += 1;
    } else if (inHunk && text.startsWith(" ")) {
      line += 1;
    }
  }
  return added;
}

function quotedEnd(text: string, start: number, quote: string): number {
  let at = start + 1;
  while (at < text.length && text[at] !== quote && text[at] !== "\n") at += text[at] === "\\" ? 2 : 1;
  return Math.min(at + 1, text.length);
}

function templateEnd(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length && text[at] !== "`") at += text[at] === "\\" ? 2 : 1;
  return Math.min(at + 1, text.length);
}

function lineEnd(text: string, start: number): number {
  const at = text.indexOf("\n", start);
  return at === -1 ? text.length : at;
}

function blockEnd(text: string, start: number): number {
  const at = text.indexOf("*/", start + 2);
  return at === -1 ? text.length : at + 2;
}

function startsRegex(text: string, start: number): boolean {
  let at = start - 1;
  while (at >= 0 && (text[at] === " " || text[at] === "\t")) at -= 1;
  const before = text[at];
  return before === undefined || before === "\n" || REGEX_BEFORE.includes(before);
}

// Returns the end of a regular expression literal that starts here, or `start` when it is not one.
function regexEnd(text: string, start: number): number {
  let at = start + 1;
  let inClass = false;
  while (at < text.length && text[at] !== "\n") {
    const ch = text[at];
    if (ch === "\\") at += 1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return at + 1;
    at += 1;
  }
  return start;
}

function literalEnd(text: string, at: number): number {
  const ch = text[at];
  const next = text[at + 1];
  if (ch === '"' || ch === "'") return quotedEnd(text, at, ch);
  if (ch === "`") return templateEnd(text, at);
  if (ch !== "/") return at;
  if (next === "/") return lineEnd(text, at);
  if (next === "*") return blockEnd(text, at);
  return startsRegex(text, at) ? regexEnd(text, at) : at;
}

// The same text with every string, template, comment and regular expression blanked, so positions still line up.
export function maskSource(text: string): string {
  const out = text.split("");
  let at = 0;
  while (at < text.length) {
    const end = literalEnd(text, at);
    if (end <= at) {
      at += 1;
      continue;
    }
    for (let blank = at; blank < end; blank++) if (out[blank] !== "\n") out[blank] = " ";
    at = end;
  }
  return out.join("");
}

// Every pattern has the `d` flag and one capture group: the token to change.
function sitesOf(masked: string, pattern: RegExp, kind: string, replace: (found: string) => string | null): Site[] {
  const sites: Site[] = [];
  for (const match of masked.matchAll(pattern)) {
    const span = match.indices?.[1];
    const replacement = replace(match[1] ?? "");
    if (span !== undefined && replacement !== null) sites.push({ kind, start: span[0], end: span[1], replacement });
  }
  return sites;
}

// One-token changes a careful reader would call a plausible slip. Positions are in the masked line.
export function plantableSites(masked: string): Site[] {
  if (SKIPPED_LINE.test(masked) || masked.trim() === "") return [];
  const flip = (found: string): string | null => FLIP[found] ?? null;
  const plusOne = (found: string): string | null => {
    const plain = found.length <= 9 && (found === "0" || !found.startsWith("0"));
    return plain ? String(Number(found) + 1) : null;
  };
  return [
    ...sitesOf(masked, / (<=|>=|<|>) /dg, "comparison boundary", flip),
    ...sitesOf(masked, / ([+-]) /dg, "plus and minus", flip),
    ...sitesOf(masked, / (&&|\|\|) /dg, "and and or", flip),
    ...sitesOf(masked, /\b(true|false)\b/dg, "true and false", flip),
    ...sitesOf(masked, /(?<![\w.$])(\d+)(?![\w.])/dg, "number plus one", plusOne),
    ...sitesOf(masked, /(?<![\w)\]$!])(!)(?![=!])/dg, "dropped not", () => ""),
  ].sort((a, b) => a.start - b.start);
}

export function pickEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const chosen = new Set(Array.from({ length: max }, (_, index) => Math.floor((index * items.length) / max)));
  return items.filter((_, index) => chosen.has(index));
}

interface Candidate extends Planted { path: string; original: string; changed: string }

interface Source { original: string; all: string[]; masked: string[] }

function loadSource(path: string): Source {
  const original = readFileSync(path, "utf8");
  return { original, all: original.split("\n"), masked: maskSource(original).split("\n") };
}

function candidatesFor(tree: string, lines: AddedLine[]): Candidate[] {
  const found: Candidate[] = [];
  const sources = new Map<string, Source>();
  for (const added of lines.filter((entry) => SOURCE_FILE.test(entry.file))) {
    const path = join(tree, added.file);
    const source = sources.get(path) ?? loadSource(path);
    sources.set(path, source);
    const { original, all } = source;
    const actual = all[added.line - 1];
    if (actual === undefined || actual.replace(/\r$/, "") !== added.text.replace(/\r$/, "")) continue;
    for (const site of plantableSites(source.masked[added.line - 1] ?? "")) {
      const mutated = actual.slice(0, site.start) + site.replacement + actual.slice(site.end);
      const changed = [...all.slice(0, added.line - 1), mutated, ...all.slice(added.line)].join("\n");
      found.push({ file: added.file, line: added.line, kind: site.kind, mutated, path, original, changed });
    }
  }
  return found;
}

function keptKeys(report: WitnessReport): Set<string> {
  return new Set(report.outcomes.filter((outcome) => outcome.merge === "pass" && outcome.parent !== "flaky" && outcome.main !== "flaky").map((outcome) => `${outcome.role}::${outcome.name}`));
}

// Runs the kept suites once against one planted bug. Null when the code no longer loads, so that bug is not counted.
async function tryBug(tree: string, suites: BlindSuite[], kept: Set<string>, bug: Candidate): Promise<boolean | null> {
  writeFileSync(bug.path, bug.changed);
  try {
    const results = await runSuites(tree, suites, 1);
    return [...results].some(([key, result]) => kept.has(key) && result.status === "fail");
  } catch {
    return null;
  } finally {
    writeFileSync(bug.path, bug.original);
  }
}

function verdict(failsOnParent: number, planted: number, caught: number): MeaningReport {
  if (failsOnParent === 0) return { failsOnParent, planted, caught, meaningful: false, reason: "no kept prosecutor test fails on the parent commit, so a pass proves nothing new" };
  if (planted > 0 && caught === 0) return { failsOnParent, planted, caught, meaningful: false, reason: `none of the ${planted} planted bugs was caught, so the kept tests could not tell a broken change from a working one` };
  const reason = planted === 0 ? "no one-token bug could be planted in the changed src/ lines" : `${caught} of ${planted} planted bugs were caught`;
  return { failsOnParent, planted, caught, meaningful: true, reason: `a kept prosecutor test fails on the parent; ${reason}` };
}

// A pass proves something only if a kept test fails before the change and notices small bugs after it.
export async function checkMeaning(ctx: NightContext, file: CaseFile, suites: BlindSuite[], report: WitnessReport): Promise<MeaningReport> {
  const kept = keptKeys(report);
  const failsOnParent = report.outcomes.filter((outcome) => outcome.role === "prosecutor" && outcome.parent === "fail" && kept.has(`${outcome.role}::${outcome.name}`)).length;
  if (failsOnParent === 0) return verdict(0, 0, 0);
  const name = `${file.caseId}-meaning`;
  try {
    const tree = await freshTree(ctx.target, ctx.paths, name, file.mergeSha);
    const bugs = pickEvenly(candidatesFor(tree, addedLines(file.diff)), MAX_PLANTED);
    const usable = usableSuites(suites);
    let planted = 0;
    let caught = 0;
    for (const bug of bugs) {
      const outcome = await tryBug(tree, usable, kept, bug);
      if (outcome === null) {
        ctx.log.append("STEP", `skipped a planted bug (${bug.kind}) in ${bug.file}:${bug.line}: the code no longer loads`, { case: file.caseId, step: "meaning" });
        continue;
      }
      planted += 1;
      if (outcome) caught += 1;
    }
    return verdict(failsOnParent, planted, caught);
  } finally {
    await removeTree(ctx.target, ctx.paths, name).catch(() => undefined);
  }
}
