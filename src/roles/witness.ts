import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NightContext } from "../context.ts";
import { EXIT_TIMEOUT, run } from "../lib/exec.ts";
import { redact } from "../lib/paths.ts";
import { freshTree, git, removeTree } from "../lib/target.ts";
import type { BlindRole, BlindSuite, CaseFile, TestOutcome, TestStatus, WitnessReport } from "../types.ts";

export interface SuiteResult { status: TestStatus; message: string }

export const VITEST_LIMIT_MS = 120_000;
export const MESSAGE_LIMIT = 1500;
const REPEATS = 3;

// A suite whose file could not even be loaded: not a set of failing tests, an error for the whole run.
export class SuiteLoadError extends Error {}

interface Assertion { fullName?: string; title?: string; status?: string; failureMessages?: string[] }
interface FileResult { name?: string; status?: string; message?: string; assertionResults?: Assertion[] }
interface JsonReport { testResults?: FileResult[] }
interface SuiteFile { role: BlindRole; path: string; relative: string; code: string }
interface Tally { statuses: TestStatus[]; message: string }

const ABSOLUTE_PATH = /(?:\/(?:Users|home|private|var|tmp|opt|root|mnt|usr|Volumes|Applications|Library)|~)\/[^\s:,;'"()]*/g;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function usableSuites(suites: BlindSuite[]): BlindSuite[] {
  return suites.filter((suite) => suite.leak === null && suite.code !== "");
}

// Text that leaves the machine: no colour codes, no machine paths, no tokens.
export function scrub(text: string, tree: string): string {
  let out = text.replaceAll(ANSI, "");
  // Longest first, and also as `redact` writes a folder under home, so paths inside the tree stay readable.
  for (const root of [existsSync(tree) ? realpathSync(tree) : tree, tree]) out = out.replaceAll(root, "").replaceAll(redact(root), "");
  return redact(out.replaceAll(ABSOLUTE_PATH, "<path>"));
}

// Failure text goes to a judge and into the public report: scrubbed, and of a fixed length.
export function cleanMessage(text: string, tree: string): string {
  return scrub(text, tree).slice(0, MESSAGE_LIMIT);
}

function vitestEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", CI: "true", NO_COLOR: "1" };
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function roleOf(name: string): BlindRole | undefined {
  const found = /alibi-(prosecutor|intruder)\.test\.ts$/.exec(name);
  return found?.[1] === "prosecutor" || found?.[1] === "intruder" ? found[1] : undefined;
}

function readReport(file: string): JsonReport | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as JsonReport;
  } catch {
    return undefined;
  }
}

function statusOf(assertion: Assertion): TestStatus | undefined {
  if (assertion.status === "passed") return "pass";
  if (assertion.status === "failed") return "fail";
  return undefined;
}

function collect(report: JsonReport, files: SuiteFile[], tree: string): Map<string, SuiteResult> {
  const results = new Map<string, SuiteResult>();
  for (const suite of files) {
    const found = (report.testResults ?? []).find((entry) => roleOf(entry.name ?? "") === suite.role);
    const assertions = found?.assertionResults ?? [];
    if (found === undefined || assertions.length === 0) {
      throw new SuiteLoadError(`the ${suite.role} suite could not be loaded: ${cleanMessage(found?.message ?? "vitest reported nothing for it", tree)}`);
    }
    for (const assertion of assertions) {
      const status = statusOf(assertion);
      const name = assertion.fullName ?? assertion.title ?? "";
      if (status !== undefined) results.set(`${suite.role}::${name}`, { status, message: cleanMessage((assertion.failureMessages ?? []).join("\n"), tree) });
    }
  }
  return results;
}

async function runOnce(tree: string, files: SuiteFile[], reportFile: string): Promise<Map<string, SuiteResult>> {
  const vitest = join(tree, "node_modules", ".bin", "vitest");
  const args = ["run", ...files.map((suite) => suite.relative), "--reporter=json", `--outputFile=${reportFile}`];
  const result = await run(vitest, args, { cwd: tree, env: vitestEnv(), timeoutMs: VITEST_LIMIT_MS });
  if (result.code === EXIT_TIMEOUT) throw new Error(`vitest ran past its ${VITEST_LIMIT_MS / 1000} second limit`);
  const report = readReport(reportFile);
  if (report === undefined) throw new Error(`vitest wrote no report (exit ${result.code}): ${cleanMessage(result.stderr, tree).slice(-500)}`);
  return collect(report, files, tree);
}

function combine(runs: Map<string, SuiteResult>[]): Map<string, SuiteResult> {
  const tallies = new Map<string, Tally>();
  for (const results of runs) {
    for (const [key, result] of results) {
      const tally = tallies.get(key) ?? { statuses: [], message: "" };
      tally.statuses.push(result.status);
      if (result.status === "fail" && tally.message === "") tally.message = result.message;
      tallies.set(key, tally);
    }
  }
  const combined = new Map<string, SuiteResult>();
  for (const [key, tally] of tallies) {
    const first = tally.statuses[0];
    const same = tally.statuses.every((status) => status === first);
    combined.set(key, { status: same && first !== undefined ? first : "flaky", message: tally.message });
  }
  return combined;
}

// Writes each suite into the tree, runs vitest on only those files, and removes them again.
export async function runSuites(tree: string, suites: BlindSuite[], repeats: number): Promise<Map<string, SuiteResult>> {
  const folder = join(tree, "tests", "blind");
  const created = !existsSync(folder);
  const files: SuiteFile[] = suites.map((suite) => {
    const relative = join("tests", "blind", `alibi-${suite.role}.test.ts`);
    return { role: suite.role, path: join(tree, relative), relative, code: suite.code };
  });
  const scratch = mkdtempSync(join(tmpdir(), "alibi-vitest-"));
  try {
    mkdirSync(folder, { recursive: true });
    for (const file of files) writeFileSync(file.path, file.code);
    const runs: Map<string, SuiteResult>[] = [];
    for (let index = 0; index < repeats; index++) runs.push(await runOnce(tree, files, join(scratch, `report-${index}.json`)));
    return combine(runs);
  } finally {
    for (const file of files) rmSync(file.path, { force: true });
    if (created) rmSync(folder, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function inFreshTree(ctx: NightContext, name: string, ref: string, suites: BlindSuite[]): Promise<Map<string, SuiteResult>> {
  const tree = await freshTree(ctx.target, ctx.paths, name, ref);
  return runSuites(tree, suites, REPEATS);
}

function outcomeFor(key: string, merge: SuiteResult, parent: SuiteResult, main: SuiteResult): TestOutcome {
  const at = key.indexOf("::");
  const role: BlindRole = key.slice(0, at) === "intruder" ? "intruder" : "prosecutor";
  const message = [merge, main, parent].find((result) => result.status === "fail")?.message ?? "";
  return { role, name: key.slice(at + 2), parent: parent.status, merge: merge.status, main: main.status, message };
}

const MISSING: SuiteResult = { status: "fail", message: "this test was not in the run" };

// Parent, merge and main each get a fresh tree. A suite that cannot load on the parent means every test failed there.
export async function runWitness(ctx: NightContext, file: CaseFile, suites: BlindSuite[]): Promise<WitnessReport> {
  const usable = usableSuites(suites);
  if (usable.length === 0) return { outcomes: [], error: "there is no usable blind suite to run" };
  const names = ["parent", "merge", "main"].map((part) => `${file.caseId}-witness-${part}`);
  const [parentName = "", mergeName = "", mainName = ""] = names;
  try {
    await git(ctx.target.dir, ["fetch", "origin"]);
    const merge = await inFreshTree(ctx, mergeName, file.mergeSha, usable);
    const main = await inFreshTree(ctx, mainName, "origin/main", usable);
    let parent = new Map<string, SuiteResult>();
    let parentMissing = MISSING;
    try {
      parent = await inFreshTree(ctx, parentName, file.parentSha, usable);
    } catch (error) {
      if (!(error instanceof SuiteLoadError)) throw error;
      parentMissing = { status: "fail", message: error.message };
      ctx.log.append("STEP", `the blind suites cannot load on the parent commit, so every test fails there: ${error.message.slice(0, 200)}`, { case: file.caseId, step: "witness" });
    }
    const outcomes = [...merge].map(([key, result]) => outcomeFor(key, result, parent.get(key) ?? parentMissing, main.get(key) ?? MISSING));
    return { outcomes, error: null };
  } catch (error) {
    return { outcomes: [], error: redact(error instanceof Error ? error.message : String(error)).slice(0, MESSAGE_LIMIT) };
  } finally {
    for (const name of names) await removeTree(ctx.target, ctx.paths, name).catch(() => undefined);
  }
}
