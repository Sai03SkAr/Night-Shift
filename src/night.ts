import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { ModelProvider } from "@future-agi/omega-core";
import { readLog, readRunFile, writeLedger } from "./ledger.ts";
import type { RunFile } from "./ledger.ts";
import { writeJsonAtomic } from "./lib/files.ts";
import { DEFAULT_GH_BIN, DEFAULT_SONAR_URL, DEFAULT_TIRION_BIN } from "./lib/defaults.ts";
import { relayLogs } from "./lib/log-channel.ts";
import { Log } from "./lib/log.ts";
import type { Logger } from "./lib/log.ts";
import { buildPaths } from "./lib/paths.ts";
import type { RunPaths } from "./lib/paths.ts";
import { TirionModel } from "./lib/tirion-model.ts";
import { run as execute } from "./lib/exec.ts";
import { CLERK_TIMEOUT_MS, chooseWords } from "./morning.ts";
import { writeReport } from "./report.ts";
import type { ClerkWords, Ledger } from "./types.ts";

export const MAX_RESTARTS = 20;
export const RESTART_DELAY_MS = 5000;
const MAX_DELAY_FACTOR = 64;
const STABLE_SHIFT_MS = 10 * 60_000;
export const HEARTBEAT_MS = 5 * 60_000;
const STOP_GRACE_MS = 20_000;
const HOUR_MS = 3_600_000;
const SHIFT_FILE = fileURLToPath(new URL("./shift.ts", import.meta.url));

export interface NightOptions {
  target: string | null;
  sonarKey: string | null;
  hours: number;
  crashAfterMinutes: number;
  runId: string | null;
  canaryHash: string;
  limit: number | null;
  once: boolean;
}

export interface NightDeps {
  env: NodeJS.ProcessEnv;
  // The program that is the shift. `--run-id <id>` is added to its arguments.
  shift: { program: string; args: string[] };
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  out: (line: string) => void;
  restartDelayMs: number;
  heartbeatMs: number;
  // The model the Clerk answers on at the end of the night.
  clerkModel: (paths: RunPaths, log: Logger) => ModelProvider;
  // How long the Clerk may take before the report is written without it.
  clerkTimeoutMs: number;
  // Stops the night cleanly, like SIGINT or SIGTERM do.
  signal?: AbortSignal;
}

// The same Tirion-backed model the shift's agents use. Quota never waits here: the night is already over.
function tirionClerkModel(env: NodeJS.ProcessEnv): NightDeps["clerkModel"] {
  return (paths, log) => new TirionModel({ ctx: { paths, log, env, nightOver: () => true }, receiptsDir: join(paths.home, "model-answers"), workDir: join(paths.home, "model"), timeoutSeconds: 120 });
}

export function defaultDeps(env: NodeJS.ProcessEnv = process.env): NightDeps {
  const delay = Number(env["ALIBI_RESTART_DELAY_MS"]);
  return {
    env,
    shift: { program: process.execPath, args: [SHIFT_FILE] },
    now: () => new Date(),
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    out: (line) => console.log(line),
    restartDelayMs: Number.isFinite(delay) && delay >= 0 && env["ALIBI_RESTART_DELAY_MS"] !== undefined ? delay : RESTART_DELAY_MS,
    heartbeatMs: HEARTBEAT_MS,
    clerkModel: tirionClerkModel(env),
    clerkTimeoutMs: CLERK_TIMEOUT_MS,
  };
}

function positive(text: string | undefined, name: string, fallback: number): number {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} must be a number of at least 0`);
  return value;
}

export function parseNightArgs(argv: string[]): NightOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      target: { type: "string" },
      "sonar-key": { type: "string" },
      hours: { type: "string" },
      "crash-after": { type: "string" },
      "run-id": { type: "string" },
      "canary-hash": { type: "string" },
      limit: { type: "string" },
      once: { type: "boolean" },
    },
  });
  const limit = positive(values["limit"], "limit", 0);
  return {
    target: values["target"] ?? null,
    sonarKey: values["sonar-key"] ?? null,
    hours: positive(values["hours"], "hours", 8.5),
    crashAfterMinutes: positive(values["crash-after"], "crash-after", 0),
    runId: values["run-id"] ?? null,
    canaryHash: values["canary-hash"] ?? "",
    limit: limit === 0 ? null : limit,
    once: values["once"] === true,
  };
}

const REAL_TOOLS: Record<string, string> = { ALIBI_TIRION_BIN: DEFAULT_TIRION_BIN, ALIBI_GH_BIN: DEFAULT_GH_BIN, ALIBI_SONAR_URL: DEFAULT_SONAR_URL };

// Stand-in tools replace the real ones only through these variables. A variable that is unset, empty or set to the real default changes nothing.
export function isStandIn(env: NodeJS.ProcessEnv): boolean {
  return Object.entries(REAL_TOOLS).some(([name, real]) => (env[name] ?? "") !== "" && env[name] !== real);
}

export function defaultRunId(now: Date): string {
  return `${now.toISOString().slice(0, 16).replace("T", "-").replace(":", "")}-night`;
}

async function alibiCommit(paths: RunPaths): Promise<string> {
  const result = await execute("git", ["rev-parse", "HEAD"], { cwd: paths.repoRoot, input: "" });
  return result.code === 0 ? result.stdout.trim() : "unknown";
}

async function openRun(options: NightOptions, paths: RunPaths, deps: NightDeps): Promise<RunFile> {
  const existing = readRunFile(paths);
  if (existing !== undefined) return { ...existing, finishedAt: null };
  if (options.target === null) throw new Error("--target <owner/repo> is required to start a new run");
  const startedAt = deps.now();
  const file: RunFile = {
    id: paths.runId,
    target: options.target,
    sonarKey: options.sonarKey,
    hours: options.hours,
    crashAfterMinutes: options.crashAfterMinutes,
    limit: options.limit,
    once: options.once,
    startedAt: startedAt.toISOString(),
    endsAt: new Date(startedAt.getTime() + options.hours * HOUR_MS).toISOString(),
    finishedAt: null,
    standIn: isStandIn(deps.env),
    commit: await alibiCommit(paths),
    canaryHash: options.canaryHash,
  };
  writeJsonAtomic(paths.runJson, file);
  return file;
}

interface Exit { code: number | null; signal: NodeJS.Signals | null }
type Outcome = "finished" | "gave_up" | "stopped";

// Starts the shift in its own process group and starts it again when it dies.
class Supervisor {
  private readonly deps: NightDeps;
  private readonly paths: RunPaths;
  private readonly log: Log;
  private shift: ChildProcess | null = null;
  private stopping = false;
  private crashDue = false;
  private plannedDeath = false;
  private unexpectedDeaths = 0;
  private deathsInARow = 0;

  constructor(deps: NightDeps, paths: RunPaths, log: Log) {
    this.deps = deps;
    this.paths = paths;
    this.log = log;
  }

  // One SIGKILL to the shift process only, so a worker it started is left behind exactly as in a real crash.
  planCrash(): void {
    this.crashDue = true;
    this.tryCrash();
  }

  private tryCrash(): void {
    const pid = this.shift?.pid;
    if (!this.crashDue || pid === undefined) return;
    this.crashDue = false;
    this.plannedDeath = true;
    this.log.append("PLANNED_CRASH", `killing the shift (pid ${pid}) with SIGKILL, as declared before the night`, { data: { pid } });
    process.kill(pid, "SIGKILL");
  }

  beat(): void {
    this.log.append("HEARTBEAT", `the night is running, shift pid ${this.shift?.pid ?? "none"}`, { data: { pid: this.shift?.pid ?? null, unexpectedDeaths: this.unexpectedDeaths } });
  }

  stop(): void {
    this.stopping = true;
    const child = this.shift;
    if (child === null || child.exitCode !== null) return;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS).unref();
  }

  private launch(): Promise<Exit> {
    const { program, args } = this.deps.shift;
    const child = spawn(program, [...args, "--run-id", this.paths.runId], { detached: true, stdio: ["ignore", "pipe", "pipe", "ipc"], env: this.deps.env });
    this.shift = child;
    relayLogs(this.log, child);
    child.stdout?.on("data", (chunk: Buffer) => this.deps.out(chunk.toString().trimEnd()));
    child.stderr?.on("data", (chunk: Buffer) => this.deps.out(chunk.toString().trimEnd()));
    const exited = new Promise<Exit>((resolve) => {
      child.once("error", () => resolve({ code: 1, signal: null }));
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    this.tryCrash();
    return exited;
  }

  // Grows while the shift keeps dying, so an outage does not use up the restarts in minutes.
  private restartDelay(planned: boolean, livedMs: number): number {
    if (livedMs >= STABLE_SHIFT_MS) this.deathsInARow = 0;
    if (planned) return this.deps.restartDelayMs;
    this.deathsInARow += 1;
    return this.deps.restartDelayMs * Math.min(2 ** (this.deathsInARow - 1), MAX_DELAY_FACTOR);
  }

  async run(): Promise<Outcome> {
    for (;;) {
      const startedAt = this.deps.now().getTime();
      const exit = await this.launch();
      const livedMs = this.deps.now().getTime() - startedAt;
      this.shift = null;
      if (this.stopping) return "stopped";
      if (exit.code === 0) return "finished";
      const planned = this.plannedDeath;
      this.plannedDeath = false;
      if (!planned) this.unexpectedDeaths += 1;
      const how = planned ? "was killed on purpose" : "died unexpectedly";
      this.log.append("SHIFT_DIED", `the shift ${how} (code ${exit.code ?? "none"}, signal ${exit.signal ?? "none"})`, { data: { planned, code: exit.code, signal: exit.signal } });
      if (this.unexpectedDeaths > MAX_RESTARTS) return "gave_up";
      await this.deps.sleep(this.restartDelay(planned, livedMs));
      if (this.stopping) return "stopped";
    }
  }
}

function endMessage(outcome: Outcome): string {
  if (outcome === "finished") return "the night is over; the shift finished cleanly";
  if (outcome === "stopped") return "the night was stopped by a signal";
  return `the shift died unexpectedly ${MAX_RESTARTS + 1} times during the night, so Alibi stopped restarting it`;
}

// A report that cannot be written is told to the person running the night and changes nothing else.
function publish(paths: RunPaths, ledger: Ledger, words: ClerkWords, deps: NightDeps): void {
  try {
    const { files } = writeReport(paths.run, ledger, words);
    deps.out(`wrote the Morning Report: ${files.join(" and ")}`);
  } catch (error) {
    deps.out(`could not write the Morning Report: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// The parent of a night. Returns the process exit code.
export async function runNight(argv: string[], deps: NightDeps = defaultDeps()): Promise<number> {
  const options = parseNightArgs(argv);
  const paths = buildPaths(options.runId ?? defaultRunId(deps.now()), deps.env);
  const run = await openRun(options, paths, deps);
  if (run.standIn) deps.out("STAND-IN MODE: Tirion, GitHub or SonarQube is replaced by a stand-in");
  const log = new Log({ file: paths.logJsonl, md: paths.logMd, echo: deps.out });
  const continued = readLog(paths.logJsonl).length > 0;
  const crashPlanned = run.crashAfterMinutes > 0 && !readLog(paths.logJsonl).some((entry) => entry.event === "PLANNED_CRASH");
  log.append("RUN_START", `${run.standIn ? "STAND-IN MODE. " : ""}${continued ? "Continuing" : "Starting"} the night for ${run.target}, run ${run.id}, ending at ${run.endsAt}`, { data: { runId: run.id, target: run.target, standIn: run.standIn, hours: run.hours, crashAfterMinutes: run.crashAfterMinutes } });

  const supervisor = new Supervisor(deps, paths, log);
  const timers: NodeJS.Timeout[] = [setInterval(() => supervisor.beat(), deps.heartbeatMs)];
  if (crashPlanned) timers.push(setTimeout(() => supervisor.planCrash(), run.crashAfterMinutes * 60_000));
  const stop = () => supervisor.stop();
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
  for (const name of signals) process.once(name, stop);
  deps.signal?.addEventListener("abort", stop, { once: true });
  try {
    const outcome = await supervisor.run();
    const finished = { ...run, finishedAt: deps.now().toISOString() };
    // The ledger is on disk before the Clerk starts, so nothing the Clerk does can lose it.
    const before = writeLedger(paths, finished, deps.now());
    const words = await chooseWords({ ledger: before, stopped: outcome === "stopped", model: deps.clerkModel(paths, log), log, paths, timeoutMs: deps.clerkTimeoutMs });
    log.append("RUN_END", endMessage(outcome), { data: { outcome } });
    writeJsonAtomic(paths.runJson, finished);
    publish(paths, writeLedger(paths, finished, deps.now()), words, deps);
    return outcome === "finished" ? 0 : 1;
  } finally {
    for (const timer of timers) clearTimeout(timer);
    for (const name of signals) process.removeListener(name, stop);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runNight(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
  // Nothing may keep the night alive once it has ended, a hung Clerk's worker included.
  process.exit();
}
