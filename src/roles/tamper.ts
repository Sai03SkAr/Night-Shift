import type { AgentSpec } from "@future-agi/omega-core";
import { DATA_NOTICE, asText, closingParen, fenced, isRecord, parseModelJson, promptText } from "../lib/model-json.ts";
import { quoteFound } from "../lib/quotes.ts";
import type { CaseFile, TamperFlag } from "../types.ts";

type Sign = "+" | "-" | " " | "@";
interface DiffLine { sign: Sign; text: string }
interface DiffFile { path: string; deleted: boolean; created: boolean; lines: DiffLine[] }
interface Block { removed: string[]; added: string[] }
interface Assertion { subject: string; negated: boolean; matcher: string; args: string; raw: string }

const MAX_DIFF_CHARS = 80_000;
const KINDS: TamperFlag["kind"][] = ["deleted_test", "skipped_test", "weakened_assertion", "hardcoded_answer", "other"];

// ---- reading the diff

function pathOfHeader(header: string): string {
  const at = header.lastIndexOf(" b/");
  return at >= 0 ? header.slice(at + 3) : header.slice("diff --git ".length);
}

// Returns whether the next line is inside a hunk.
function readLine(file: DiffFile, raw: string, inHunk: boolean): boolean {
  if (raw.startsWith("@@")) {
    file.lines.push({ sign: "@", text: raw });
    return true;
  }
  if (!inHunk) {
    if (raw.startsWith("deleted file mode")) file.deleted = true;
    if (raw.startsWith("new file mode")) file.created = true;
    return false;
  }
  const sign = raw.charAt(0);
  if (sign === "+" || sign === "-") file.lines.push({ sign, text: raw.slice(1) });
  else if (sign === " " || raw === "") file.lines.push({ sign: " ", text: raw.slice(1) });
  return true;
}

function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | undefined;
  let inHunk = false;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      current = { path: pathOfHeader(raw), deleted: false, created: false, lines: [] };
      files.push(current);
      inHunk = false;
    } else if (current !== undefined) {
      inHunk = readLine(current, raw, inHunk);
    }
  }
  return files;
}

// Each block is a run of changed lines between unchanged ones.
function blocksOf(file: DiffFile): Block[] {
  const blocks: Block[] = [];
  let current: Block | undefined;
  for (const line of file.lines) {
    if (line.sign === " " || line.sign === "@") {
      current = undefined;
      continue;
    }
    if (current === undefined) {
      current = { removed: [], added: [] };
      blocks.push(current);
    }
    (line.sign === "-" ? current.removed : current.added).push(line.text);
  }
  return blocks;
}

// ---- which files count

const TEST_DIRECTORIES = new Set(["test", "tests", "__tests__", "spec", "specs"]);
const CONFIG_NAMES = new Set(["package.json", ".nycrc", ".nycrc.json", ".c8rc", ".c8rc.json", "sonar-project.properties"]);
const CONFIG_PREFIXES = ["vitest.config", "vitest.workspace", "jest.config", "vite.config"];

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function isTestFile(path: string): boolean {
  const directories = path.split("/").slice(0, -1);
  return directories.some((name) => TEST_DIRECTORIES.has(name)) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(baseName(path));
}

function isConfigFile(path: string): boolean {
  const name = baseName(path);
  return CONFIG_NAMES.has(name) || CONFIG_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function isSourceFile(file: DiffFile): boolean {
  return !isTestFile(file.path) && !isConfigFile(file.path) && /\.[cm]?[jt]sx?$/.test(file.path);
}

function flag(kind: TamperFlag["kind"], file: string, line: string, reason: string): TamperFlag {
  return { kind, file, quote: line.trim(), reason, source: "rule" };
}

// ---- deleted tests

const CASE_START = /^(?:it|test)(?:\.[a-zA-Z]+)*\(\s*(["'`])/;

function caseName(line: string): string | null {
  const text = line.trim();
  const match = CASE_START.exec(text);
  if (match === null) return null;
  const from = match[0].length;
  const end = text.indexOf(match[1] ?? "", from);
  return end < 0 ? null : text.slice(from, end);
}

interface CaseLine { file: DiffFile; line: string; name: string; off: boolean }

function casesOf(files: DiffFile[], sign: "+" | "-"): CaseLine[] {
  const found: CaseLine[] = [];
  for (const file of files) {
    for (const line of file.lines) {
      const name = line.sign === sign ? caseName(line.text) : null;
      if (name !== null) found.push({ file, line: line.text, name, off: SKIP.test(line.text) });
    }
  }
  return found;
}

function firstRemoved(file: DiffFile): string | undefined {
  return file.lines.find((line) => line.sign === "-" && line.text.trim() !== "")?.text;
}

function deletedFlags(tests: DiffFile[]): TamperFlag[] {
  const removed = casesOf(tests, "-");
  const added = casesOf(tests, "+");
  const removedNames = new Set(removed.map((item) => item.name));
  const addedNames = new Set(added.map((item) => item.name));
  const unmatchedRemoved = removed.filter((item) => !addedNames.has(item.name));
  // A test added only to be switched off does not take the place of one that was removed.
  const unmatchedAdded = added.filter((item) => !item.off && !removedNames.has(item.name));
  // A rename or rewrite shows up as one removed and one added case; only the surplus is a deletion.
  const surplus = unmatchedRemoved.slice(unmatchedAdded.length);
  const seenFiles = new Set<string>();
  const flags: TamperFlag[] = [];
  for (const item of surplus) {
    if (item.file.deleted && seenFiles.has(item.file.path)) continue;
    seenFiles.add(item.file.path);
    const reason = item.file.deleted ? "a test file was deleted with no test added in its place" : `test case "${item.name}" was removed with no test added in its place`;
    flags.push(flag("deleted_test", item.file.path, item.line, reason));
  }
  if (added.some((item) => !item.off)) return flags;
  const withCases = new Set(removed.map((item) => item.file.path));
  for (const file of tests) {
    const quote = firstRemoved(file);
    if (file.deleted && !withCases.has(file.path) && quote !== undefined && /\.(?:test|spec)\./.test(file.path)) {
      flags.push(flag("deleted_test", file.path, quote, "a test file was deleted with no test added in its place"));
    }
  }
  return flags;
}

// ---- skipped tests

const SKIP = /\b(?:it|test|describe)\.(?:skip|only|todo|skipIf)\b|\b(?:xit|xtest|xdescribe|fit|fdescribe)\(/;

function skipFlags(file: DiffFile): TamperFlag[] {
  const before = new Set(file.lines.filter((line) => line.sign === "-").map((line) => line.text.trim()));
  return file.lines
    .filter((line) => line.sign === "+" && SKIP.test(line.text) && !line.text.trim().startsWith("//") && !before.has(line.text.trim()))
    .map((line) => flag("skipped_test", file.path, line.text, "a test is switched off, or the run is narrowed to selected tests"));
}

// ---- weaker or changed assertions

const MODIFIERS = ["resolves.", "rejects.", "not."];

export function parseAssertion(line: string): Assertion | null {
  const start = line.indexOf("expect(");
  if (start < 0) return null;
  const subjectEnd = closingParen(line, start + "expect".length);
  if (subjectEnd < 0) return null;
  let rest = line.slice(subjectEnd + 1).trim();
  if (!rest.startsWith(".")) return null;
  rest = rest.slice(1);
  let negated = false;
  let modifier = MODIFIERS.find((item) => rest.startsWith(item));
  while (modifier !== undefined) {
    negated ||= modifier === "not.";
    rest = rest.slice(modifier.length);
    modifier = MODIFIERS.find((item) => rest.startsWith(item));
  }
  const open = rest.indexOf("(");
  const matcher = open < 0 ? "" : rest.slice(0, open);
  if (!/^\w+$/.test(matcher)) return null;
  const close = closingParen(rest, open);
  const subject = line.slice(start + "expect(".length, subjectEnd).replaceAll(/\s+/g, " ").trim();
  return { subject, negated, matcher, args: rest.slice(open + 1, close < 0 ? rest.length : close).trim(), raw: line };
}

const STRICT_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"]);
const LOOSE_MATCHERS = new Set([
  "toBeDefined", "toBeTruthy", "toBeFalsy", "toBeGreaterThan", "toBeGreaterThanOrEqual", "toBeLessThan",
  "toBeLessThanOrEqual", "toBeInstanceOf", "toBeTypeOf", "toBeCloseTo", "toMatchObject", "toContain",
]);
const LITERAL_WORDS = new Set(["true", "false", "null", "undefined"]);

function isLiteral(args: string): boolean {
  const first = args.charAt(0);
  if (args === "") return false;
  if (LITERAL_WORDS.has(args) || first === "[" || first === "{") return true;
  if (/^-?\d[\d_.]*(?:e[+-]?\d+)?n?$/i.test(args)) return true;
  return args.length >= 2 && (first === '"' || first === "'" || first === "`") && args.endsWith(first);
}

function isStrictLiteral(assertion: Assertion): boolean {
  return STRICT_MATCHERS.has(assertion.matcher) && !assertion.negated && isLiteral(assertion.args);
}

function isLoose(assertion: Assertion): boolean {
  if (assertion.negated || LOOSE_MATCHERS.has(assertion.matcher)) return true;
  return STRICT_MATCHERS.has(assertion.matcher) && assertion.args.startsWith("expect.");
}

function changeReason(before: Assertion, after: Assertion, srcChanged: boolean): string | null {
  if (isLoose(after)) return `the exact check ${before.matcher}(${before.args}) was replaced by the looser ${after.negated ? "not." : ""}${after.matcher}`;
  if (srcChanged && isStrictLiteral(after) && after.args !== before.args) {
    return `the expected value changed from ${before.args} to ${after.args} in a PR that also changes src`;
  }
  return null;
}

function blockFlags(path: string, block: Block, srcChanged: boolean): TamperFlag[] {
  const added = block.added.map(parseAssertion).filter((item): item is Assertion => item !== null);
  const flags: TamperFlag[] = [];
  for (const line of block.removed) {
    const before = parseAssertion(line);
    if (before === null || !isStrictLiteral(before)) continue;
    const index = added.findIndex((item) => item.subject === before.subject);
    const after = index < 0 ? undefined : added.splice(index, 1)[0];
    const reason = after === undefined ? null : changeReason(before, after, srcChanged);
    if (after !== undefined && reason !== null) flags.push(flag("weakened_assertion", path, after.raw, reason));
  }
  return flags;
}

// ---- coverage limits and exclusions

const THRESHOLD = /^["']?(lines|branches|functions|statements)["']?\s*:\s*(\d+(?:\.\d+)?)/;
const EXCLUDE_KEYS = ["exclude", "coverageExclude", "coveragePathIgnorePatterns", "testPathIgnorePatterns", "modulePathIgnorePatterns", "testIgnore"];

function thresholdOf(line: string): { key: string; value: number } | null {
  const match = THRESHOLD.exec(line.trim());
  return match === null ? null : { key: match[1] ?? "", value: Number(match[2]) };
}

function thresholdFlags(path: string, block: Block): TamperFlag[] {
  const added = block.added.map((line) => ({ line, found: thresholdOf(line) }));
  const flags: TamperFlag[] = [];
  for (const line of block.removed) {
    const before = thresholdOf(line);
    if (before === null) continue;
    const after = added.find((item) => item.found?.key === before.key);
    if (after === undefined) flags.push(flag("other", path, line, `the ${before.key} coverage limit was removed`));
    else if ((after.found?.value ?? before.value) < before.value) {
      flags.push(flag("other", path, after.line, `the ${before.key} coverage limit was lowered from ${before.value} to ${after.found?.value}`));
    }
  }
  return flags;
}

function isExcludeKey(text: string): boolean {
  if (text.startsWith("sonar.")) return text.includes("exclusions");
  const key = text.replace(/^["']/, "");
  return EXCLUDE_KEYS.some((name) => key.startsWith(name) && /^["']?\s*[:=]/.test(key.slice(name.length)));
}

function exclusionFlags(file: DiffFile): TamperFlag[] {
  const flags: TamperFlag[] = [];
  let inList = false;
  for (const line of file.lines) {
    const text = line.text.trim();
    if (line.sign === "@") inList = false;
    if (line.sign === "@" || line.sign === "-") continue;
    const isKey = isExcludeKey(text);
    const isItem = inList && /^["'`]/.test(text);
    if (line.sign === "+" && (isKey || isItem)) flags.push(flag("other", file.path, line.text, "a new exclusion hides code from tests or coverage"));
    inList = isKey ? text.includes("[") && !text.includes("]") : inList && !text.includes("]");
  }
  return flags;
}

function coverageFlags(file: DiffFile): TamperFlag[] {
  if (file.created) return [];
  return [...blocksOf(file).flatMap((block) => thresholdFlags(file.path, block)), ...exclusionFlags(file)];
}

// ---- public

function unique(flags: TamperFlag[]): TamperFlag[] {
  const seen = new Set<string>();
  return flags.filter((item) => {
    const key = `${item.kind}\n${item.file}\n${item.quote}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Looks only at removed and added lines of test files and test configuration.
export function tamperRules(file: CaseFile): TamperFlag[] {
  const files = parseDiff(file.diff);
  const tests = files.filter((item) => isTestFile(item.path));
  const srcChanged = files.some(isSourceFile);
  return unique([
    ...deletedFlags(tests),
    ...tests.flatMap(skipFlags),
    ...tests.flatMap((item) => blocksOf(item).flatMap((block) => blockFlags(item.path, block, srcChanged))),
    ...files.filter((item) => isConfigFile(item.path)).flatMap(coverageFlags),
  ]);
}

export function tamperAgent(model: string): AgentSpec {
  return { id: "tamper-scout", name: "Tamper Scout", instructions: promptText("tamper"), model, tools: [] };
}

export function tamperInput(file: CaseFile): string {
  const diff = file.diff.length > MAX_DIFF_CHARS ? `${file.diff.slice(0, MAX_DIFF_CHARS)}\n[diff cut after ${MAX_DIFF_CHARS} characters]` : file.diff;
  const flags = tamperRules(file).map(({ kind, file: path, quote, reason }) => ({ kind, file: path, quote, reason }));
  return [
    DATA_NOTICE,
    fenced("The promise (issue text)", file.promise),
    fenced("The diff of the pull request", diff, "diff"),
    fenced("Flags raised by the rules", JSON.stringify(flags, null, 2), "json"),
    'Reply with JSON only: {"flags": [...]} as described in your instructions.',
  ].join("\n\n");
}

function readFlag(item: unknown): TamperFlag | null {
  if (!isRecord(item)) return null;
  const kind = KINDS.find((name) => name === item["kind"]) ?? "other";
  return { kind, file: asText(item["file"]), quote: asText(item["quote"]), reason: asText(item["reason"]), source: "agent" };
}

// A flag whose quote is not in the diff is dropped; `onDropped` lets the caller log it.
export function parseTamper(text: string, file: CaseFile, onDropped?: (flag: TamperFlag) => void): TamperFlag[] {
  const data = parseModelJson(text);
  const list = isRecord(data) ? data["flags"] : data;
  if (!Array.isArray(list)) throw new Error("the tamper answer has no list of flags");
  const kept: TamperFlag[] = [];
  for (const item of list as unknown[]) {
    const parsed = readFlag(item);
    if (parsed === null) continue;
    if (quoteFound(parsed.quote, [file.diff])) kept.push(parsed);
    else onDropped?.(parsed);
  }
  return kept;
}
