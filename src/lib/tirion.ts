import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FileSubagentSessionStore, LocalSandbox, SubagentSupervisor, createShellSubagentProfile } from "@future-agi/omega-core";
import { DEFAULT_TIRION_BIN } from "./defaults.ts";
import { readJson } from "./files.ts";
import type { Logger } from "./log.ts";
import type { RunPaths } from "./paths.ts";

export type TirionStatus = "completed" | "failed" | "timeout" | "connection" | "quota";
export const TIRION_ROLES = ["prosecutor", "intruder", "tamper", "judge", "fixer", "clerk"] as const;
export type TirionRole = (typeof TIRION_ROLES)[number];
export interface TirionJob {
  id: string;
  cwd: string;
  promptFile: string;
  mode: "ask" | "plan" | "build";
  allowTools: string[];
  denyTools: string[];
  timeoutSeconds: number;
  schema?: Record<string, unknown>;
  // Picks the model from ALIBI_MODELS or ALIBI_MODEL.
  role?: TirionRole;
}
export interface TirionResult {
  status: TirionStatus;
  text: string;
  costUsd: number;
  sessionId: string | null;
  transcriptFile: string;
  exitCode: number;
  inputTokens: number;
  outputTokens: number;
}
export interface TirionContext {
  paths: Pick<RunPaths, "home" | "transcripts" | "workerJson">;
  log: Logger;
  env?: NodeJS.ProcessEnv;
  sleep?: (ms: number) => Promise<void>;
  // True once the night is over, so a quota wait gives up.
  nightOver?: () => boolean;
  // Told of every quota wait, so the case clock can leave that time out.
  onQuotaWait?: (ms: number) => void;
}

export const EXIT_CONNECTION = 75;
export const EXIT_TIMEOUT = 143;
const MINUTE = 60_000;
const QUOTA_WAITS_MS = [5 * MINUTE, 15 * MINUTE, 30 * MINUTE];
const CONNECTION_WAIT_MS = 30_000;
const MAX_RESUMES = 3;
const WRAPPER = fileURLToPath(new URL("./tirion-wrapper.ts", import.meta.url));
// CLAUDE_CONFIG_DIR is a folder path, not a token: without it a Claude login outside the default folder cannot be found.
const ENV_ALLOWED = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "TERM", "CLAUDE_CONFIG_DIR"];
const QUOTA_FIELD = /quota|rate.?limit/i;
const QUOTA_WORDS = /limit reached|out of quota|quota (?:exceeded|exhausted|reached)|usage limit|limit exceeded/i;
// Seen for real: exit 1, classified as a failure, with only this text to tell a dropped connection apart.
const CONNECTION_WORDS = /provider stream failed|stopped before it answered/i;
const RESUME_PROMPT = "Continue where you stopped and finish the task. Any background command has ended: do not wait for it. Carry on, and keep every command under 90 seconds.";
const DEFAULT_PROFILE = "claude-plan";

interface ResultFile {
  session_id?: string;
  outcome?: unknown;
  exit_code?: number;
  exit_classification?: string;
  final_text?: string;
  error?: string;
  usage?: { turn?: UsageBlock; session?: UsageBlock };
}
interface UsageBlock { estimated_usd_micros?: number; input_tokens?: number; output_tokens?: number }
interface Attempt { status: TirionStatus; text: string; costUsd: number; sessionId: string | null; exitCode: number; inputTokens: number; outputTokens: number }

// Only these variables reach the worker: no GitHub or SonarQube token can.
export function workerEnv(env: NodeJS.ProcessEnv, ghConfigDir: string): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && (ENV_ALLOWED.includes(key) || key.startsWith("ALIBI_"))) picked[key] = value;
  }
  picked["GH_CONFIG_DIR"] = ghConfigDir;
  return picked;
}

function outcomeStatus(result: ResultFile): string | undefined {
  const outcome = result.outcome;
  if (typeof outcome === "object" && outcome !== null && "status" in outcome && typeof outcome.status === "string") return outcome.status;
  return undefined;
}

export function isQuota(result: ResultFile): boolean {
  const structured = `${result.exit_classification ?? ""} ${JSON.stringify(result.outcome ?? "")}`;
  return QUOTA_FIELD.test(structured) || QUOTA_WORDS.test(`${result.error ?? ""} ${result.final_text ?? ""}`);
}

export function classify(exitCode: number, result: ResultFile | undefined): TirionStatus {
  if (exitCode === 0 && result !== undefined && outcomeStatus(result) === "completed") return "completed";
  if (result !== undefined && isQuota(result)) return "quota";
  if (exitCode === EXIT_TIMEOUT) return "timeout";
  if (exitCode === EXIT_CONNECTION || CONNECTION_WORDS.test(result?.error ?? "")) return "connection";
  return "failed";
}

// The model for a role: its entry in ALIBI_MODELS, else ALIBI_MODEL, else undefined (Tirion's own default).
export function modelFor(env: NodeJS.ProcessEnv, role: TirionRole | undefined): string | undefined {
  const named = new Map<string, string>();
  for (const part of (env["ALIBI_MODELS"] ?? "").split(",")) {
    const [name, model] = part.split("=").map((piece) => piece.trim());
    if (name !== undefined && name !== "" && model !== undefined && model !== "") named.set(name, model);
  }
  const fallback = env["ALIBI_MODEL"]?.trim();
  return (role === undefined ? undefined : named.get(role)) ?? (fallback === "" ? undefined : fallback);
}

function modelArgs(env: NodeJS.ProcessEnv, role: TirionRole | undefined): string[] {
  const model = modelFor(env, role);
  if (model === undefined) return [];
  const profile = env["ALIBI_PROVIDER_PROFILE"]?.trim() || DEFAULT_PROFILE;
  return ["--build-provider-profile", profile, "--build-base-model", model];
}

function tirionArgs(job: TirionJob, env: NodeJS.ProcessEnv, resultFile: string, schemaFile: string | undefined, resumeId: string | undefined): string[] {
  const prompt = resumeId === undefined ? `@${job.promptFile}` : RESUME_PROMPT;
  const args = ["--prompt", prompt, "--format", "jsonl", "--result-file", resultFile, "--mode", job.mode, "--timeout", String(job.timeoutSeconds), "--quiet", "--no-subagents", "--no-memory-auto-save"];
  if (resumeId !== undefined) args.push("--resume", resumeId);
  args.push(...modelArgs(env, job.role));
  for (const tool of job.allowTools) args.push("--allow-tool", tool);
  for (const tool of job.denyTools) args.push("--deny-tool", tool);
  if (schemaFile !== undefined) args.push("--output-schema", `@${schemaFile}`);
  return args;
}

// One run at a time: the supervisor id is fixed and there is one worker.json.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function launch(job: TirionJob, ctx: TirionContext, resumeId: string | undefined): Promise<Attempt> {
  const env = ctx.env ?? process.env;
  const { home, transcripts, workerJson } = ctx.paths;
  mkdirSync(transcripts, { recursive: true });
  mkdirSync(job.cwd, { recursive: true });
  const resultFile = join(transcripts, `${job.id}.result.json`);
  const transcript = join(transcripts, `${job.id}.jsonl`);
  const ghConfig = join(home, "gh-empty");
  mkdirSync(ghConfig, { recursive: true });
  rmSync(resultFile, { force: true });
  let schemaFile: string | undefined;
  if (job.schema !== undefined) {
    schemaFile = join(transcripts, `${job.id}.schema.json`);
    writeFileSync(schemaFile, JSON.stringify(job.schema));
  }
  const bin = env["ALIBI_TIRION_BIN"] ?? DEFAULT_TIRION_BIN;
  const wrapperArgs = [WRAPPER, "--worker-file", workerJson, "--transcript", transcript, "--cwd", job.cwd, "--", bin, ...tirionArgs(job, env, resultFile, schemaFile, resumeId)];
  const profile = createShellSubagentProfile({
    id: `tirion-${job.id}`,
    name: `tirion ${job.id}`,
    command: process.execPath,
    args: wrapperArgs,
    // Longer than Tirion's own timeout, so Tirion reports its own timeout first.
    timeoutMs: (job.timeoutSeconds + 60) * 1000,
  });
  process.env["OMEGA_HOME"] ??= join(home, "omega");
  const supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(join(home, "subagents.json")), supervisorId: "alibi" });
  const sandbox = new LocalSandbox({ mode: "local", root: job.cwd, inheritEnv: false });
  try {
    const started = await supervisor.start({ task: `tirion job ${job.id}`, stdin: "", profile, sandbox, cwd: ".", env: workerEnv(env, ghConfig) });
    const finished = await supervisor.wait(started.id);
    const timedOut = finished.status === "timed_out";
    const exitCode = timedOut ? EXIT_TIMEOUT : (finished.result?.exitCode ?? 1);
    return toAttempt(exitCode, readJson<ResultFile>(resultFile), finished.error ?? finished.result?.stderr ?? "");
  } finally {
    supervisor.dispose();
    // Awaited, so nothing of a finished worker is still being killed after this returns.
    await sandbox.dispose();
  }
}

function toAttempt(exitCode: number, result: ResultFile | undefined, stderr: string): Attempt {
  const usage = result?.usage?.turn ?? result?.usage?.session;
  return {
    status: classify(exitCode, result),
    text: result?.final_text ?? result?.error ?? stderr,
    costUsd: (usage?.estimated_usd_micros ?? 0) / 1_000_000,
    sessionId: result?.session_id ?? null,
    exitCode,
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
  };
}

export function runTirion(job: TirionJob, ctx: TirionContext): Promise<TirionResult> {
  return exclusive(() => runJob(job, ctx));
}

async function runJob(job: TirionJob, ctx: TirionContext): Promise<TirionResult> {
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  ctx.log.append("WORKER_START", `tirion ${job.mode} job ${job.id}`, { data: { job: job.id, mode: job.mode, cwd: job.cwd } });
  const total = { costUsd: 0, inputTokens: 0, outputTokens: 0 };
  let sessionId: string | null = null;
  let resumeId: string | undefined;
  let resumes = 0;
  let quotaWaits = 0;
  for (;;) {
    const attempt = await launch(job, ctx, resumeId);
    total.costUsd += attempt.costUsd;
    total.inputTokens += attempt.inputTokens;
    total.outputTokens += attempt.outputTokens;
    sessionId = attempt.sessionId ?? sessionId;
    resumeId = undefined;
    let wait = 0;
    if (attempt.status === "connection" && resumes < MAX_RESUMES) {
      resumes += 1;
      wait = CONNECTION_WAIT_MS * resumes;
      resumeId = sessionId ?? undefined;
      ctx.log.append("STEP", `connection lost; resuming in ${wait / 1000}s`, { data: { job: job.id, resume: resumes, sessionId } });
    } else if (attempt.status === "quota" && ctx.nightOver?.() !== true) {
      wait = QUOTA_WAITS_MS[Math.min(quotaWaits, QUOTA_WAITS_MS.length - 1)] ?? 30 * MINUTE;
      quotaWaits += 1;
      ctx.onQuotaWait?.(wait);
      ctx.log.append("QUOTA_WAIT", `provider limit reached; waiting ${wait / MINUTE} minutes`, { data: { job: job.id, minutes: wait / MINUTE, wait: quotaWaits } });
    }
    if (wait === 0) {
      ctx.log.append("WORKER_END", `tirion job ${job.id} ${attempt.status}`, { data: { job: job.id, status: attempt.status, exitCode: attempt.exitCode, costUsd: total.costUsd } });
      return { ...total, status: attempt.status, text: attempt.text, sessionId, transcriptFile: join(ctx.paths.transcripts, `${job.id}.jsonl`), exitCode: attempt.exitCode };
    }
    await sleep(wait);
  }
}
