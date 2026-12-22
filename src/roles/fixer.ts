import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as TS from "typescript";
import type { NightContext } from "../context.ts";
import { run } from "../lib/exec.ts";
import { sha256 } from "../lib/files.ts";
import { DATA_NOTICE, fenced, promptText } from "../lib/model-json.ts";
import { redact } from "../lib/paths.ts";
import { withReceipt } from "../lib/receipts.ts";
import { freshTree, git } from "../lib/target.ts";
import { workerEnv } from "../lib/tirion.ts";
import type { BlindRole, BlindSuite, CaseFile, GateIssue, TestOutcome } from "../types.ts";
import { testSource } from "./judge.ts";

type Ts = typeof TS.default;
export interface FixerResult { ok: boolean; sha: string; branch: string; note: string; costUsd: number }

const AUTHOR_NAME = "Sai03SkAr";
const AUTHOR_EMAIL = "180021334+Sai03SkAr@users.noreply.github.com";
const CHECK_TIMEOUT_MS = 10 * 60_000;
const FIX_TIMEOUT_SECONDS = 900;
const OUTPUT_TAIL_CHARS = 3000;
const BRIEF_MESSAGE_CHARS = 3000;
const TIRION_TOOLS = ["read_slice", "list_dir", "grep", "glob", "write_file", "apply_patch", "shell"];
const DENIED_TOOLS = ["webfetch", "websearch", "publish_pr_review"];

export function fixBranch(pr: number): string {
  return `alibi/fix-pr-${pr}`;
}

export function blindTestPath(pr: number, role: BlindRole): string {
  return `tests/blind/pr-${pr}.${role}.test.ts`;
}

// ---- the locked tests

interface TestCall { title: string; path: string; start: number; end: number }

// A dropped name may be the test's own title, its full "describe > title" path, or either with a `role::` prefix.
function droppedFor(dropped: string[], role: BlindRole): Set<string> {
  const names = new Set<string>();
  for (const entry of dropped) {
    const other = entry.startsWith("prosecutor::") || entry.startsWith("intruder::");
    if (entry.startsWith(`${role}::`)) names.add(entry.slice(role.length + 2));
    else if (!other) names.add(entry);
  }
  return names;
}

function titleOf(call: TS.CallExpression, ts: Ts): string | null {
  const first = call.arguments[0];
  return first !== undefined && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) ? first.text : null;
}

function baseCallName(expression: TS.Expression, ts: Ts): string | null {
  if (ts.isIdentifier(expression)) return expression.text;
  return ts.isPropertyAccessExpression(expression) ? baseCallName(expression.expression, ts) : null;
}

function collectCalls(
  statements: readonly TS.Statement[],
  parents: string[],
  source: TS.SourceFile,
  ts: Ts,
  found: TestCall[],
): void {
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const call = statement.expression;
    const kind = baseCallName(call.expression, ts);
    const title = titleOf(call, ts);
    if (title === null) continue;
    if (kind === "it" || kind === "test") {
      found.push({ title, path: [...parents, title].join(" > "), start: statement.getStart(source), end: statement.getEnd() });
    } else if (kind === "describe") {
      const body = call.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
      if (body !== undefined && (ts.isArrowFunction(body) || ts.isFunctionExpression(body)) && ts.isBlock(body.body)) {
        collectCalls(body.body.statements, [...parents, title], source, ts, found);
      }
    }
  }
}

function widen(code: string, start: number, end: number): [number, number] {
  let from = start;
  let to = end;
  while (from > 0 && (code.charAt(from - 1) === " " || code.charAt(from - 1) === "\t")) from -= 1;
  while (to < code.length && (code.charAt(to) === " " || code.charAt(to) === "\t")) to += 1;
  if (code.charAt(to) === "\r") to += 1;
  if (code.charAt(to) === "\n") to += 1;
  return [from, to];
}

// Deletes each named `it(...)` or `test(...)` call, found with the TypeScript parser rather than by text matching.
export async function dropTests(code: string, names: Set<string>): Promise<string> {
  if (names.size === 0) return code;
  const { default: ts } = await import("typescript");
  const source = ts.createSourceFile("suite.test.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const calls: TestCall[] = [];
  collectCalls(source.statements, [], source, ts, calls);
  let result = code;
  const doomed = calls.filter((call) => names.has(call.title) || names.has(call.path));
  for (const call of doomed.toSorted((a, b) => b.start - a.start)) {
    const [from, to] = widen(code, call.start, call.end);
    result = `${result.slice(0, from)}${result.slice(to)}`;
  }
  return result;
}

// Path (relative to the tree) to the exact text that will be committed. Only suites with a confirmed failing test.
export async function lockedContents(file: CaseFile, suites: BlindSuite[], failed: TestOutcome[], dropped: string[] = []): Promise<Record<string, string>> {
  const roles = new Set(failed.map((outcome) => outcome.role));
  const contents: Record<string, string> = {};
  for (const suite of suites.filter((item) => roles.has(item.role))) {
    contents[blindTestPath(file.pr, suite.role)] = await dropTests(suite.code, droppedFor(dropped, suite.role));
  }
  return contents;
}

// Path to SHA-256, in the shape the gatekeeper wants.
export async function lockedTests(file: CaseFile, suites: BlindSuite[], failed: TestOutcome[], dropped: string[] = []): Promise<Record<string, string>> {
  const contents = await lockedContents(file, suites, failed, dropped);
  return Object.fromEntries(Object.entries(contents).map(([path, text]) => [path, sha256(text)]));
}

// ---- the brief

function briefPath(ctx: NightContext, file: CaseFile, name: string): string {
  return join(ctx.paths.home, "briefs", `${file.caseId}-${name}`);
}

function failingSection(failed: TestOutcome[], suites: BlindSuite[], file: CaseFile): string[] {
  return failed.flatMap((outcome) => {
    const suite = suites.find((item) => item.role === outcome.role);
    const code = suite === undefined ? null : testSource(suite.code, outcome.name);
    return [
      `## Failing test: ${outcome.name}`,
      `It is in \`${blindTestPath(file.pr, outcome.role)}\`, which is locked.`,
      ...(code === null ? [] : [fenced("Test code", code, "ts")]),
      fenced("Failure message", outcome.message.slice(0, BRIEF_MESSAGE_CHARS)),
    ];
  });
}

function issuesSection(issues: GateIssue[]): string[] {
  if (issues.length === 0) return [];
  const lines = issues.map((issue) => `- ${issue.rule} (${issue.severity}) ${issue.file}${issue.line === null ? "" : `:${issue.line}`}: ${issue.message}`);
  return ["## SonarQube found these issues in the last attempt. Fix them too.", fenced("SonarQube issues", lines.join("\n"))];
}

function buildBrief(file: CaseFile, failed: TestOutcome[], suites: BlindSuite[], issues: GateIssue[], lastNote: string | null): string {
  return [
    promptText("fixer"),
    DATA_NOTICE,
    fenced("The promise (issue text)", file.promise),
    ...failingSection(failed, suites, file),
    ...issuesSection(issues),
    ...(lastNote === null ? [] : ["## The last attempt was refused by the checks", fenced("Check output", lastNote)]),
  ].join("\n\n");
}

// ---- the checks that code, not the model, makes

function tail(text: string): string {
  const clean = redact(text.trim());
  return clean.length > OUTPUT_TAIL_CHARS ? clean.slice(-OUTPUT_TAIL_CHARS) : clean;
}

// `git status --porcelain` lines are "XY path" or "XY old -> new"; paths with odd characters are quoted.
export function changedPaths(porcelain: string): string[] {
  const paths: string[] = [];
  for (const line of porcelain.split("\n")) {
    if (line.length < 4) continue;
    for (const part of line.slice(3).split(" -> ")) paths.push(part.startsWith('"') && part.endsWith('"') ? part.slice(1, -1) : part);
  }
  return paths;
}

function outside(paths: string[], locked: string[]): string[] {
  return paths.filter((path) => !path.startsWith("src/") && !locked.includes(path));
}

function hashProblems(dir: string, locked: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [path, text] of Object.entries(locked)) {
    const full = join(dir, path);
    if (!existsSync(full)) problems.push(`${path} is missing`);
    else if (sha256(readFileSync(full, "utf8")) !== sha256(text)) problems.push(`${path} was changed`);
  }
  return problems;
}

async function npmCheck(ctx: NightContext, dir: string, args: string[], label: string): Promise<string | null> {
  const env = { ...workerEnv(ctx.env, join(ctx.paths.home, "gh-empty")), CI: "1" };
  const result = await run("npm", args, { cwd: dir, env, timeoutMs: CHECK_TIMEOUT_MS });
  if (result.code === 0) return null;
  return `${label} failed (exit ${result.code}):\n${tail(`${result.stdout}\n${result.stderr}`)}`;
}

async function checkTree(ctx: NightContext, dir: string, locked: Record<string, string>): Promise<string | null> {
  const status = await git(dir, ["status", "--porcelain", "-uall"]);
  const stray = outside(changedPaths(status), Object.keys(locked));
  if (stray.length > 0) return `refused: the fix touched files outside src/: ${stray.join(", ")}`;
  const changed = hashProblems(dir, locked);
  if (changed.length > 0) return `refused: the blind tests must stay as they were: ${changed.join(", ")}`;
  return (await npmCheck(ctx, dir, ["run", "typecheck"], "typecheck")) ?? (await npmCheck(ctx, dir, ["test"], "the test suite"));
}

async function commit(dir: string, file: CaseFile, locked: string[]): Promise<string | null> {
  await git(dir, ["add", "-A", "--", "src", ...locked]);
  const staged = (await git(dir, ["diff", "--cached", "--name-only"])).trim();
  if (staged === "") return null;
  const title = file.title.replaceAll(/\s+/g, " ").slice(0, 70);
  const identity = ["-c", `user.name=${AUTHOR_NAME}`, "-c", `user.email=${AUTHOR_EMAIL}`, "-c", "commit.gpgsign=false"];
  await git(dir, [...identity, "commit", "-m", `Fix PR #${file.pr}: ${title}`, "-m", "Fix written by Tirion for Alibi."]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

// ---- the work

function writeLocked(dir: string, locked: Record<string, string>): void {
  for (const [path, text] of Object.entries(locked)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

async function prepareTree(ctx: NightContext, file: CaseFile, round: number, branch: string): Promise<string> {
  const name = `${file.caseId}-fix`;
  const existing = ctx.paths.tree(file.caseId, "fix");
  if (round > 1 && existsSync(join(existing, ".git"))) return existing;
  return freshTree(ctx.target, ctx.paths, name, "origin/main", branch);
}

interface Attempt { file: CaseFile; suites: BlindSuite[]; failed: TestOutcome[]; round: number; issues: GateIssue[]; locked: Record<string, string> }

function failure(note: string, costUsd: number, branch: string): FixerResult {
  return { ok: false, sha: "", branch, note, costUsd };
}

async function attemptFix(ctx: NightContext, input: Attempt): Promise<FixerResult> {
  const { file, suites, failed, round, issues, locked } = input;
  const branch = fixBranch(file.pr);
  const dir = await prepareTree(ctx, file, round, branch);
  writeLocked(dir, locked);
  const notePath = briefPath(ctx, file, "fix-last-note.txt");
  const lastNote = round > 1 && existsSync(notePath) ? readFileSync(notePath, "utf8") : null;
  const brief = briefPath(ctx, file, `fix-r${round}.md`);
  mkdirSync(dirname(brief), { recursive: true });
  writeFileSync(brief, buildBrief(file, failed, suites, issues, lastNote));
  ctx.log.append("STEP", `fixer round ${round} started`, { case: file.caseId, step: "fixer" });
  const result = await ctx.tirion({
    id: `fix-${file.caseId}-r${round}`,
    cwd: dir,
    promptFile: brief,
    mode: "build",
    role: "fixer",
    allowTools: TIRION_TOOLS,
    denyTools: DENIED_TOOLS,
    timeoutSeconds: FIX_TIMEOUT_SECONDS,
  });
  if (result.status !== "completed") return failure(`tirion did not finish the fix (${result.status}): ${tail(result.text)}`, result.costUsd, branch);
  const problem = await checkTree(ctx, dir, locked);
  if (problem !== null) {
    writeFileSync(notePath, problem);
    return failure(problem, result.costUsd, branch);
  }
  const sha = await commit(dir, file, Object.keys(locked));
  if (sha === null) return failure("tirion changed nothing, so there is nothing to commit", result.costUsd, branch);
  rmSync(notePath, { force: true });
  return { ok: true, sha, branch, note: `committed ${sha.slice(0, 10)}`, costUsd: result.costUsd };
}

async function branchHas(ctx: NightContext, branch: string, sha: string): Promise<boolean> {
  try {
    await git(ctx.target.dir, ["merge-base", "--is-ancestor", sha, `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

// A receipt that names a commit the branch no longer holds is ignored, and the round runs again.
async function receipted(ctx: NightContext, input: Attempt): Promise<FixerResult> {
  const key = {
    round: input.round,
    pr: input.file.pr,
    failed: input.failed.map((outcome) => `${outcome.role}::${outcome.name}`),
    issues: input.issues,
    locked: Object.fromEntries(Object.entries(input.locked).map(([path, text]) => [path, sha256(text)])),
  };
  for (let again = 0; ; again += 1) {
    const state = { ran: false };
    const result = await withReceipt(ctx.paths.receipts(input.file.caseId), `fixer-r${input.round}`, { ...key, again }, async () => {
      state.ran = true;
      return attemptFix(ctx, input);
    });
    if (state.ran || !result.ok || (await branchHas(ctx, result.branch, result.sha))) return result;
  }
}

// `failed` holds only the kept tests; `dropped` names the tests of the same suites that were thrown out as wrong or flaky.
export async function runFixer(
  ctx: NightContext,
  file: CaseFile,
  suites: BlindSuite[],
  failed: TestOutcome[],
  round: number,
  issues: GateIssue[],
  dropped: string[] = [],
): Promise<FixerResult> {
  const locked = await lockedContents(file, suites, failed, dropped);
  return receipted(ctx, { file, suites, failed, round, issues, locked });
}
