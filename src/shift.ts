import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCase } from "./case.ts";
import type { NightContext } from "./context.ts";
import { readDocket, readResults, readRunFile, writeLedger } from "./ledger.ts";
import type { RunFile } from "./ledger.ts";
import { readJson, writeJsonAtomic } from "./lib/files.ts";
import { DEFAULT_SONAR_URL } from "./lib/defaults.ts";
import { createGitHub } from "./lib/github.ts";
import { killRecordedWorker, sweepByFolder } from "./lib/leftovers.ts";
import { shiftLogger } from "./lib/log-channel.ts";
import type { Logger } from "./lib/log.ts";
import { takeLock, LockHeldError } from "./lib/lock.ts";
import { buildPaths, isCaseId } from "./lib/paths.ts";
import type { RunPaths } from "./lib/paths.ts";
import { createSonar } from "./lib/sonar.ts";
import { prepareTarget } from "./lib/target.ts";
import { TirionModel } from "./lib/tirion-model.ts";
import { runTirion } from "./lib/tirion.ts";
import type { TirionContext } from "./lib/tirion.ts";
import { nextWork } from "./queue.ts";
import type { QueueState, Work } from "./queue.ts";
import { docketEntries, freezeDocket } from "./roles/docket.ts";
import type { DocketEntry } from "./types.ts";

export const DEFAULT_MAX_USD = 40;

export function parseShiftArgs(argv: string[]): { runId: string } {
  const at = argv.indexOf("--run-id");
  const runId = at === -1 ? undefined : argv[at + 1];
  if (runId === undefined || runId === "") throw new Error("usage: node src/shift.ts --run-id <id>");
  return { runId };
}

export function maxUsd(env: NodeJS.ProcessEnv): number {
  const value = Number(env["ALIBI_MAX_USD"]);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_USD;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// Cases that were started and have no result: the shift died inside them.
export function openCases(paths: RunPaths): string[] {
  let names: string[];
  try {
    names = readdirSync(join(paths.run, "cases"));
  } catch {
    return [];
  }
  return names.filter((name) => isCaseId(name) && existsSync(paths.checkpoint(name)) && !existsSync(paths.result(name))).sort(compareText);
}

// What a test may swap for a stand-in: the case itself, the clock's waiting, and the end of the process.
export interface ShiftTools {
  runCase: typeof runCase;
  sleep: (ms: number) => Promise<void>;
  exit: (code: number) => void;
}

const REAL_TOOLS: ShiftTools = {
  runCase,
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  exit: (code) => process.exit(code),
};

interface Shift { ctx: NightContext; run: RunFile; paths: RunPaths; log: Logger; quota: { ms: number }; tools: ShiftTools }

// Pull requests merged since the docket froze become new cases. The frozen docket itself is never touched.
async function addNewPrs(shift: Shift, known: DocketEntry[]): Promise<DocketEntry[]> {
  const { ctx, paths, log } = shift;
  const seen = new Set(known.map((entry) => entry.pr));
  let fresh: DocketEntry[];
  try {
    fresh = (await docketEntries(ctx)).filter((entry) => !seen.has(entry.pr));
  } catch (error) {
    log.append("STEP", `could not look for new pull requests: ${error instanceof Error ? error.message : String(error)}`, { step: "docket" });
    return known;
  }
  if (fresh.length === 0) return known;
  const added = [...(readJson<DocketEntry[]>(join(paths.run, "added.json")) ?? []), ...fresh];
  writeJsonAtomic(join(paths.run, "added.json"), added);
  log.append("STEP", `${fresh.length} pull request(s) merged since the docket froze were added: ${fresh.map((entry) => `#${entry.pr}`).join(", ")}`, { step: "docket", data: { added: fresh.map((entry) => entry.pr) } });
  return [...known, ...fresh];
}

function startContext(paths: RunPaths, env: NodeJS.ProcessEnv, log: Logger, run: RunFile, quota: { ms: number }, sleep: ShiftTools["sleep"]): NightContext {
  const endsAt = Date.parse(run.endsAt);
  const now = () => new Date();
  const tirionContext: TirionContext = {
    paths,
    log,
    env,
    sleep,
    nightOver: () => Date.now() >= endsAt,
    onQuotaWait: (ms) => {
      quota.ms += ms;
    },
  };
  const model = new TirionModel({ ctx: tirionContext, receiptsDir: join(paths.home, "model-answers"), workDir: join(paths.home, "model") });
  return {
    paths,
    log,
    env,
    target: { repo: run.target, dir: paths.target, sonarKey: run.sonarKey ?? "" },
    github: createGitHub(env),
    sonar: createSonar(env["ALIBI_SONAR_URL"] ?? DEFAULT_SONAR_URL),
    tirion: (job) => runTirion(job, tirionContext),
    model,
    sleep,
    now,
    quotaWaitedMs: () => quota.ms,
  };
}

// Start order: lock, leftovers, target, frozen docket. Everything before the first case is the same on every start.
async function prepare(shift: Shift): Promise<{ docket: DocketEntry[]; skipped: string[]; open: string[] }> {
  const { ctx, paths, log } = shift;
  await killRecordedWorker(paths.workerJson, log);
  await sweepByFolder([paths.rooms, paths.trees], log);
  const target = await prepareTarget(shift.run.target, paths, log);
  ctx.target.dir = target.dir;
  ctx.target.sonarKey = shift.run.sonarKey ?? target.sonarKey;
  await freezeDocket(ctx);
  return { docket: readDocket(paths), skipped: readResults(paths).map((result) => result.caseId), open: openCases(paths) };
}

function stopLedger(shift: Shift): void {
  writeLedger(shift.paths, shift.run, new Date());
}

function stateOf(shift: Shift, docket: DocketEntry[]): QueueState {
  const results = readResults(shift.paths);
  return {
    docket,
    results,
    open: openCases(shift.paths),
    startedAtMs: Date.parse(shift.run.startedAt),
    nowMs: Date.now(),
    endsAtMs: Date.parse(shift.run.endsAt),
    costUsd: results.reduce((sum, result) => sum + result.costUsd, 0),
    maxUsd: maxUsd(shift.ctx.env),
    limit: shift.run.limit,
    once: shift.run.once,
  };
}

// New pull requests are looked for whenever the first pass has nothing left to hand out.
function wantsNewPrs(next: Work, once: boolean): boolean {
  if (once) return false;
  return next.kind === "wait" || (next.kind === "case" && next.pass > 0 && !next.resumed);
}

function logPacing(log: Logger, state: QueueState): void {
  const passed = Math.round((100 * (state.nowMs - state.startedAtMs)) / (state.endsAtMs - state.startedAtMs));
  log.append("STEP", `pacing: $${state.costUsd.toFixed(2)} of $${state.maxUsd.toFixed(2)} spent, ${passed}% of the night passed; next cross-examination later`, { step: "pacing" });
}

async function work(shift: Shift, first: { docket: DocketEntry[]; skipped: string[]; open: string[] }): Promise<string> {
  const { ctx, log, run } = shift;
  let docket = first.docket;
  if (first.open.length > 0) log.append("STEP", `open case(s) to resume: ${first.open.join(", ")}; already finished: ${first.skipped.join(", ") || "none"}`, { step: "resume", data: { open: first.open, skipped: first.skipped } });
  let pacingLogged = false;
  for (;;) {
    const state = stateOf(shift, docket);
    const next = nextWork(state);
    if (wantsNewPrs(next, run.once)) {
      const grown = await addNewPrs(shift, docket);
      if (grown.length !== docket.length) {
        docket = grown;
        continue;
      }
    }
    if (next.kind === "done") return next.reason;
    if (next.kind === "wait") {
      if (next.paced && !pacingLogged) {
        logPacing(log, state);
        pacingLogged = true;
      }
      await ctx.sleep(next.ms);
    } else {
      await shift.tools.runCase(ctx, next.entry, next.pass);
      pacingLogged = false;
      stopLedger(shift);
    }
  }
}

// The child process of a night. Returns the process exit code.
export async function runShift(argv: string[], env: NodeJS.ProcessEnv = process.env, viaParent = false, given: Partial<ShiftTools> = {}): Promise<number> {
  const tools: ShiftTools = { ...REAL_TOOLS, ...given };
  const { runId } = parseShiftArgs(argv);
  const paths = buildPaths(runId, env);
  const run = readRunFile(paths);
  if (run === undefined) throw new Error(`there is no run.json for ${runId}`);
  const log = shiftLogger({ file: paths.logJsonl, md: paths.logMd }, viaParent);
  let held: Awaited<ReturnType<typeof takeLock>>;
  try {
    held = await takeLock(paths.lock);
  } catch (error) {
    if (error instanceof LockHeldError) {
      log.append("STEP", error.message, { step: "lock" });
      return 3;
    }
    throw error;
  }
  const quota = { ms: 0 };
  const shift: Shift = { ctx: startContext(paths, env, log, run, quota, tools.sleep), run, paths, log, quota, tools };
  const stop = async (): Promise<void> => {
    await killRecordedWorker(paths.workerJson, log);
    held.release();
    tools.exit(143);
  };
  const onSignal = (): void => void stop();
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  try {
    log.append("SHIFT_START", `shift ${process.pid} started${held.tookOver === null ? "" : `, took over the lock of dead shift ${held.tookOver.pid}`}`, { data: { pid: process.pid, tookOver: held.tookOver?.pid ?? null } });
    const first = await prepare(shift);
    const reason = await work(shift, first);
    log.append(reason.includes("budget") ? "BUDGET" : "STEP", `the shift finished cleanly: ${reason}`, { step: "shift", data: { reason } });
    stopLedger(shift);
    return 0;
  } finally {
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    held.release();
  }
}

// Messages sent over IPC are delivered before the process ends.
function flushChannel(): Promise<void> {
  return new Promise((resolve) => {
    if (process.connected && process.send !== undefined) process.send({ type: "alibi-flush" }, () => resolve());
    else resolve();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.connected) process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
  try {
    process.exitCode = await runShift(process.argv.slice(2), process.env, process.connected);
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = 1;
  }
  await flushChannel();
  process.exit();
}
