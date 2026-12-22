import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLog } from "./ledger.ts";
import { isMissing, readJson } from "./lib/files.ts";
import { run } from "./lib/exec.ts";
import { verifyLog } from "./lib/log.ts";
import type { LogEntry } from "./lib/log.ts";
import { buildPaths } from "./lib/paths.ts";
import type { RunPaths } from "./lib/paths.ts";
import { startStandInSonar } from "../scripts/standin/sonar.ts";
import type { Ledger } from "./types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STANDIN = join(ROOT, "scripts", "standin");
const POLL_MS = 50;
const MINUTE_MS = 60_000;
const PRS = [
  { number: 1, issue: 11, dir: "pr-1", at: "2026-12-20T10:00:00Z" },
  { number: 2, issue: 12, dir: "pr-2", at: "2026-12-20T11:00:00Z" },
  { number: 3, issue: 13, dir: "pr-3", at: "2026-12-20T12:00:00Z" },
];

export interface Check { name: string; expected: string; actual: string; ok: boolean }

function check(name: string, expected: string, actual: string, ok: boolean): Check {
  return { name, expected, actual, ok };
}

async function sh(cwd: string, args: string[], when?: string): Promise<string> {
  const env = { ...process.env, ...(when === undefined ? {} : { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }) };
  const identity = ["-c", "user.name=Stand-in Shop", "-c", "user.email=shop@standin.test", "-c", "commit.gpgsign=false"];
  const result = await run("git", [...identity, ...args], { cwd, env, input: "" });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function overlay(from: string, to: string): void {
  cpSync(from, to, { recursive: true, filter: (source) => basename(source) !== "issue.md" });
}

interface Shop { origin: string; merged: unknown[]; issues: Record<string, { title: string; body: string }> }

// A throwaway git history: the shop, then three merged pull requests. The remote is a bare repository on disk.
async function buildShop(root: string): Promise<Shop> {
  const work = join(root, "shop-work");
  const origin = join(root, "origin.git");
  mkdirSync(work, { recursive: true });
  overlay(join(STANDIN, "shop", "base"), work);
  await sh(work, ["init", "-b", "main"]);
  await sh(work, ["add", "-A"]);
  await sh(work, ["commit", "-m", "The shop"], "2026-12-19T09:00:00Z");
  const merged: unknown[] = [];
  const issues: Shop["issues"] = {};
  for (const pr of PRS) {
    const [title = "", , ...body] = readFileSync(join(STANDIN, "shop", pr.dir, "issue.md"), "utf8").trimEnd().split("\n");
    issues[String(pr.issue)] = { title: title.replace(/^# /, ""), body: body.join("\n") };
    overlay(join(STANDIN, "shop", pr.dir), work);
    await sh(work, ["add", "-A"]);
    await sh(work, ["commit", "-m", `${issues[String(pr.issue)]?.title ?? pr.dir} (#${pr.number})`], pr.at);
    const sha = await sh(work, ["rev-parse", "HEAD"]);
    merged.push({ number: pr.number, title: issues[String(pr.issue)]?.title, body: `Closes #${pr.issue}\n\nI made the change the issue asks for.`, mergedAt: pr.at, headRefName: `feature-${pr.number}`, headRefOid: sha, mergeCommit: { oid: sha } });
  }
  await sh(root, ["init", "--bare", "-b", "main", origin]);
  await sh(work, ["push", origin, "main"]);
  return { origin, merged, issues };
}

// The shop needs only vitest, and this repository already has it: link it instead of installing anything.
function linkVitest(clone: string): void {
  const modules = join(clone, "node_modules");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules", "vitest"), join(modules, "vitest"));
  symlinkSync(join(ROOT, "node_modules", ".bin", "vitest"), join(modules, ".bin", "vitest"));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lines(file: string): string[] {
  try {
    return readFileSync(file, "utf8").split("\n").filter((line) => line !== "");
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function size(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

// The stand-in Tirion answers in milliseconds. The real one needs about 90 seconds for one case and more for a fix, and its fixer must be seen working before the kill.
export interface Plan { stateDir: string; paths: RunPaths; standIn: boolean; limitMs: number; graceMs: number }

export function planFor(real: boolean, stateDir: string, paths: RunPaths): Plan {
  return { stateDir, paths, standIn: !real, limitMs: real ? 25 * MINUTE_MS : 85_000, graceMs: real ? 10_000 : 0 };
}

// The fixer's worker is running when its helper is already writing (stand-in) or its job has started (real Tirion).
function fixerRunning(plan: Plan): boolean {
  if (plan.standIn) return existsSync(join(plan.stateDir, "writer.pid")) && size(join(plan.stateDir, "writer.log")) > 0;
  return readLog(plan.paths.logJsonl).some((entry) => entry.event === "WORKER_START" && String(entry.data?.["job"] ?? "").startsWith("fix-"));
}

function shiftPid(plan: Plan): number | null {
  const lock = readJson<{ pid: number }>(plan.paths.lock);
  return lock?.pid ?? null;
}

// SIGKILL to the shift only, the way a real crash would leave things, once the fixer's worker has been running for the plan's grace time.
export async function killShift(plan: Plan, night: Pick<ChildProcess, "exitCode">, started: number): Promise<number | null> {
  let seen: number | null = null;
  while (night.exitCode === null && Date.now() - started < plan.limitMs) {
    const pid = shiftPid(plan);
    if (pid !== null && fixerRunning(plan)) {
      seen ??= Date.now();
      if (Date.now() - seen >= plan.graceMs) {
        process.kill(pid, "SIGKILL");
        return pid;
      }
    }
    await pause(POLL_MS);
  }
  return null;
}

function startNight(runId: string, shop: Shop, env: NodeJS.ProcessEnv, output: string[]): ChildProcess {
  const args = [join(ROOT, "src", "night.ts"), "--target", shop.origin, "--sonar-key", "standin-shop", "--hours", "1", "--once", "--run-id", runId];
  const night = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  const take = (chunk: Buffer): void => {
    for (const line of chunk.toString().split("\n")) if (line.trim() !== "") output.push(line);
  };
  night.stdout?.on("data", take);
  night.stderr?.on("data", take);
  return night;
}

function stepRuns(entries: LogEntry[], caseId: string, step: string): number {
  return entries.filter((entry) => entry.event === "STEP" && entry.case === caseId && entry.step === step && entry.message.startsWith(`${step} ->`)).length;
}

function verdictOf(ledger: Ledger | undefined, pr: number): string {
  return ledger?.cases.find((item) => item.pr === pr && item.pass === 0)?.verdict ?? "none";
}

function verdicts(ledger: Ledger | undefined): string {
  return `#1 ${verdictOf(ledger, 1)}, #2 ${verdictOf(ledger, 2)}, #3 ${verdictOf(ledger, 3)}`;
}

// The stand-in's rulings are fixed, so every verdict is checked. A real model decides the verdicts: only the crashed case, #2, must be broken and fixed.
export function verdictChecks(ledger: Ledger | undefined, standIn: boolean): Check[] {
  const fix = ledger?.cases.find((item) => item.caseId === "pr-2")?.fix.state ?? "none";
  const flags = ledger?.cases.find((item) => item.caseId === "pr-3")?.tamper.map((flag) => flag.kind) ?? [];
  const flagged = flags.join(", ") || "none";
  const fixCheck = check("the broken case's fix", "ready", fix, fix === "ready");
  if (!standIn) {
    return [
      check("verdicts", "#2 broken (the others are not judged)", verdicts(ledger), verdictOf(ledger, 2) === "broken"),
      fixCheck,
      check("the tamper flags on #3 (not judged)", "anything", flagged, true),
    ];
  }
  return [
    check("verdicts", "#1 proven, #2 broken, #3 proven", verdicts(ledger), verdicts(ledger) === "#1 proven, #2 broken, #3 proven"),
    fixCheck,
    check("the weakened test was flagged on #3", "a skipped_test flag", flagged, flags.includes("skipped_test")),
  ];
}

// Each finished step of the night, once: the log's STEP lines that say where a step went.
export function finishedSteps(entries: LogEntry[], afterSeq: number): LogEntry[] {
  return entries.filter((entry) => entry.seq > afterSeq && entry.event === "STEP" && entry.step !== undefined && entry.message.startsWith(`${entry.step} ->`));
}

function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

// Prints one line per finished step, so a person can see a real night move. Returns the function that stops it.
function watchProgress(plan: Plan, started: number): () => void {
  let seen = -1;
  const tick = (): void => {
    const entries = readLog(plan.paths.logJsonl);
    for (const entry of finishedSteps(entries, seen)) console.log(`[${clock(Date.now() - started)}] ${entry.case ?? "night"}: ${entry.message}`);
    seen = entries.at(-1)?.seq ?? seen;
  };
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    tick();
  };
}

interface Facts { entries: LogEntry[]; ledger: Ledger | undefined; plan: Plan; killed: number | null; seconds: number; exitCode: number | null }

function resumedAt(entries: LogEntry[]): { next: string; skipped: string } | undefined {
  const message = entries.find((entry) => entry.event === "RESUMED" && entry.case === "pr-2")?.message ?? "";
  const found = /next=(\S+) skipped=(\S+)/.exec(message);
  return found?.[1] === undefined || found[2] === undefined ? undefined : { next: found[1], skipped: found[2] };
}

function leftoverChecks(facts: Facts): Check[] {
  const { entries, plan } = facts;
  const killed = entries.filter((entry) => entry.event === "LEFTOVER_KILLED" && entry.data?.["pid"] !== undefined);
  const hows = killed.map((entry) => String(entry.data?.["how"]));
  const writerPid = Number(lines(join(plan.stateDir, "writer.pid"))[0] ?? "0");
  const checks = [check("leftovers killed on restart", "at least 1", `${killed.length} (${hows.join(", ") || "none"})`, killed.length > 0)];
  if (!plan.standIn) return checks;
  const before = size(join(plan.stateDir, "writer.log"));
  checks.push(check("the detached helper was killed", "a folder sweep kill, helper gone", `${hows.includes("folder") ? "swept" : "not swept"}, ${isAlive(writerPid) ? "still running" : "gone"}`, hows.includes("folder") && !isAlive(writerPid) && before > 0));
  return checks;
}

function runChecks(facts: Facts): Check[] {
  const { entries, ledger, plan } = facts;
  const resumed = resumedAt(facts.entries);
  const created = lines(join(plan.stateDir, "created.jsonl")).filter((line) => line.includes("alibi/fix-pr-2")).length;
  const calls = lines(join(plan.stateDir, "tirion-calls.jsonl")).filter((line) => line.includes("blind:pr-2-prosecutor")).length;
  const clerkCalls = lines(join(plan.stateDir, "tirion-calls.jsonl")).filter((line) => line.includes('"kind":"clerk"')).length;
  const clerkSteps = entries.filter((entry) => entry.event === "STEP" && entry.step === "clerk").length;
  const report = readText(join(plan.paths.report, "index.html"));
  const died = entries.filter((entry) => entry.event === "SHIFT_DIED" && entry.data?.["planned"] === false).length;
  const skippedSteps = resumed?.skipped.split(",") ?? [];
  const chain = verifyLog(plan.paths.logJsonl);
  return [
    check("the shift was killed with SIGKILL while the fixer worked", "one unexpected death", `pid ${facts.killed ?? "none"}, ${died} unexpected death(s)`, facts.killed !== null && died === 1),
    check("the case resumed at", "fixer-1", resumed?.next ?? "no RESUMED line", resumed?.next === "fixer-1"),
    check("steps skipped on resume", "docket ... broken", skippedSteps.join(" ") || "none", ["docket", "prosecutor", "witness", "judge-agent", "weigh", "broken"].every((step) => skippedSteps.includes(step))),
    check("earlier steps that ran exactly once", "prosecutor, witness", `prosecutor ${stepRuns(entries, "pr-2", "prosecutor")}x, witness ${stepRuns(entries, "pr-2", "witness")}x, prosecutor worker ${calls}x`, stepRuns(entries, "pr-2", "prosecutor") === 1 && stepRuns(entries, "pr-2", "witness") === 1 && (!plan.standIn || calls === 1)),
    ...leftoverChecks(facts),
    check("pull requests created for the broken case", "exactly 1", String(created), created === 1),
    ...verdictChecks(ledger, plan.standIn),
    check("the log chain", "intact", chain.ok ? `intact, ${chain.lines} lines` : (chain.error ?? "broken"), chain.ok),
    check("the report banner", "STAND-IN MODE in the ledger", ledger?.run.standIn === true ? "yes" : "no", ledger?.run.standIn === true || !plan.standIn),
    check("the Morning Report page", "exists and says STAND-IN MODE", report === null ? "missing" : `written, ${report.includes("STAND-IN MODE") ? "with" : "without"} the banner`, report?.includes("STAND-IN MODE") === true),
    check("the Clerk ran", "exactly once", `${clerkSteps} in the log${plan.standIn ? `, ${clerkCalls} call(s) to the stand-in` : ""}`, clerkSteps === 1 && (!plan.standIn || clerkCalls === 1)),
    check("the night's exit code", "0", String(facts.exitCode), facts.exitCode === 0),
    check("time", `under ${plan.limitMs / 1000} s`, `${facts.seconds.toFixed(1)} s`, facts.seconds < plan.limitMs / 1000),
  ];
}

function printTable(checks: Check[]): void {
  const width = Math.max(...checks.map((item) => item.name.length));
  for (const item of checks) console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name.padEnd(width)}  ${item.actual}${item.ok ? "" : `   (expected: ${item.expected})`}`);
}

// Prints the table and the verdict. The exit code is 0 only when every check passed.
export function conclude(checks: Check[], output: string[]): number {
  printTable(checks);
  const failed = checks.filter((item) => !item.ok);
  if (failed.length > 0) console.log(`\nThe night's output, last lines:\n${output.slice(-25).join("\n")}`);
  console.log(failed.length === 0 ? "\nPlug test passed." : `\nPlug test FAILED: ${failed.length} check(s).`);
  return failed.length === 0 ? 0 : 1;
}

function stopHelper(plan: Plan): void {
  const pid = Number(lines(join(plan.stateDir, "writer.pid"))[0] ?? "0");
  if (pid > 1 && isAlive(pid)) process.kill(pid, "SIGKILL");
}

async function stopNight(night: ChildProcess): Promise<void> {
  if (night.exitCode !== null) return;
  night.kill("SIGTERM");
  await pause(500);
  if (night.exitCode === null) night.kill("SIGKILL");
}

export async function main(argv: string[]): Promise<number> {
  const real = argv.includes("--real");
  console.log(`STAND-IN MODE: ${real ? "the real Tirion with" : "Tirion,"} GitHub and SonarQube replaced by stand-ins, on a throwaway shop`);
  const root = mkdtempSync(join(tmpdir(), "alibi-plug-"));
  const stateDir = join(root, "standin");
  mkdirSync(stateDir, { recursive: true });
  const started = Date.now();
  const runId = `plug-test-${basename(root).slice(-6)}`;
  const shop = await buildShop(root);
  writeFileSync(join(stateDir, "merged.json"), JSON.stringify(shop.merged));
  writeFileSync(join(stateDir, "issues.json"), JSON.stringify(shop.issues));
  const sonar = await startStandInSonar(stateDir, shop.origin);
  const env: NodeJS.ProcessEnv = {
    ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs"), ALIBI_STANDIN_DIR: stateDir, ALIBI_GH_BIN: join(STANDIN, "gh.ts"),
    ALIBI_SONAR_URL: sonar.url, ALIBI_RESTART_DELAY_MS: "1000", ...(real ? {} : { ALIBI_TIRION_BIN: join(STANDIN, "tirion.ts") }),
  };
  const paths = buildPaths(runId, env);
  const plan = planFor(real, stateDir, paths);
  const output: string[] = [];
  const stopProgress = real ? watchProgress(plan, started) : () => undefined;
  try {
    const clone = await sh(root, ["clone", shop.origin, paths.target]).then(() => paths.target);
    linkVitest(clone);
    const night = startNight(runId, shop, env, output);
    const exited = new Promise<number | null>((resolve) => night.once("exit", (code) => resolve(code)));
    const killed = await killShift(plan, night, started);
    if (real) console.log(`the shift was killed (pid ${killed ?? "none"}) while the fixer worked; the night restarts it`);
    const timer = setTimeout(() => void stopNight(night), Math.max(1000, plan.limitMs - (Date.now() - started)));
    const exitCode = await exited;
    clearTimeout(timer);
    stopProgress();
    const facts: Facts = { entries: readLog(paths.logJsonl), ledger: readJson<Ledger>(paths.ledger), plan, killed, seconds: (Date.now() - started) / 1000, exitCode };
    return conclude(runChecks(facts), output);
  } finally {
    stopProgress();
    stopHelper(plan);
    await sonar.close();
    if (argv.includes("--keep")) console.log(`kept ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
