import { rmSync } from "node:fs";
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, toolStep, tool, workflowEdge,
} from "@future-agi/omega-core";
import type { AgentSpec, AgentWorkflowCheckpoint, AgentWorkflowEdge, JsonObject, ModelProvider, ModelRequest, ModelResponse, OmegaWorkflowStep } from "@future-agi/omega-core";
import { errorText, isBoard, newBoard, toResult } from "./case/board.ts";
import type { Board } from "./case/board.ts";
import * as steps from "./case/steps.ts";
import type { Out, StepEnv } from "./case/steps.ts";
import type { NightContext } from "./context.ts";
import { readJson, writeJsonAtomic } from "./lib/files.ts";
import { caseIdFor } from "./roles/docket.ts";
import { judgeAgent } from "./roles/judge.ts";
import { tamperAgent } from "./roles/tamper.ts";
import type { CaseResult, DocketEntry } from "./types.ts";

export interface CaseOptions {
  // Working time after which no new step starts. Quota waits do not count.
  workLimitMs?: number;
  // Omega's own limits, kept far above anything Tirion's jobs and quota waits can take.
  stepTimeoutMs?: number;
  runTimeoutMs?: number;
  roles?: Partial<steps.Roles>;
}

const HOUR = 3_600_000;
export const WORK_LIMIT_MS = 30 * 60_000;
const STEP_TIMEOUT_MS = 6 * HOUR;
const RUN_TIMEOUT_MS = 12 * HOUR;
const FAILED_CALL = "(the model call failed, so there is no answer)";

// After these steps another costly step may follow, so the clock is read.
const CHECK_AFTER = new Set(["tamper-rules", "tamper-parse", "tamper-parse-2", "prosecutor", "intruder", "witness", "judge-parse", "weigh", "broken", "fixer-1", "fixer-2", "gate-1", "gate-2"]);

type Limits = Required<Omit<CaseOptions, "roles">>;
interface Saved { version: 1; checkpoint: AgentWorkflowCheckpoint; board: Board }
interface Setup { stepsOut: OmegaWorkflowStep[]; edges: AgentWorkflowEdge[] }

function waited(ctx: NightContext): number {
  return ctx.quotaWaitedMs?.() ?? 0;
}

// Working time is the wall clock minus the quota waits that happened inside it.
async function timed<T>(env: StepEnv, work: () => Promise<T>): Promise<T> {
  const { ctx, board } = env;
  const start = ctx.now().getTime();
  const waitedBefore = waited(ctx);
  try {
    return await work();
  } finally {
    board.workMs += Math.max(0, ctx.now().getTime() - start - (waited(ctx) - waitedBefore));
  }
}

function guarded(env: StepEnv, name: string, limitMs: number, body: (input: JsonObject) => Promise<Out> | Out) {
  return async (input: JsonObject): Promise<JsonObject> => {
    const { ctx, board, caseId } = env;
    let out: Out;
    try {
      out = await timed(env, async () => body(input));
    } catch (error) {
      ctx.log.append("STEP", `${name} failed: ${errorText(error)}`, { case: caseId, step: name });
      out = steps.halt(env, `${name} failed: ${errorText(error)}`);
    }
    if (out.route !== "stop" && CHECK_AFTER.has(name) && board.workMs >= limitMs) {
      out = steps.halt(env, `the case used its ${Math.round(limitMs / 60_000)} minutes of working time before ${name} finished, so it was stopped`);
    }
    ctx.log.append("STEP", `${name} -> ${out.route}`, { case: caseId, step: name, data: { route: out.route, workMs: board.workMs } });
    return out;
  };
}

// The agents' model: counts what each answer cost and how long it took, and turns a failed call into an unreadable answer
// that the parse step reports, so one failed call gets the same second try as an unreadable one.
function caseModel(env: StepEnv, inner: ModelProvider): ModelProvider {
  return {
    id: inner.id,
    supports: inner.supports,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      try {
        const response = await timed(env, () => inner.generate(request));
        const cost = response.metadata?.["costUsd"];
        env.board.costUsd += typeof cost === "number" ? cost : 0;
        env.board.modelError = null;
        return response;
      } catch (error) {
        env.board.modelError = errorText(error);
        // Omega refuses an empty answer, so a placeholder goes on to the parse step, which reports it.
        return { content: FAILED_CALL };
      }
    },
  } as ModelProvider;
}

function toolStepFor(env: StepEnv, name: string, limitMs: number, stepTimeoutMs: number, body: (input: JsonObject) => Promise<Out> | Out): OmegaWorkflowStep {
  const definition = tool({ name, description: `case step ${name}`, execute: guarded(env, name, limitMs, body) });
  // One attempt only: a step with side effects is never retried by Omega. A restart re-runs it, and its receipts make that cheap.
  return toolStep(name, definition, { retry: { maxAttempts: 1 }, config: { timeout: stepTimeoutMs } });
}

function agentStepFor(name: string, spec: AgentSpec, from: string, stepTimeoutMs: number): OmegaWorkflowStep {
  return agentStep(name, spec, { inputFrom: `nodes.${from}.content.${name.endsWith("-2") ? "prompt2" : "prompt"}`, retry: { maxAttempts: 1 }, config: { timeout: stepTimeoutMs } });
}

function build(env: StepEnv, options: Limits, modelId: string): Setup {
  const { workLimitMs: limit, stepTimeoutMs: timeout } = options;
  const tool_ = (name: string, body: (input: JsonObject) => Promise<Out> | Out) => toolStepFor(env, name, limit, timeout, body);
  const tamper = tamperAgent(modelId);
  const judge = judgeAgent(modelId);
  const list: OmegaWorkflowStep[] = [
    tool_("docket", () => steps.docketStep(env)),
    tool_("tamper-rules", () => steps.tamperRulesStep(env)),
    agentStepFor("tamper-agent", tamper, "tamper-rules", timeout),
    tool_("tamper-parse", (input) => steps.tamperParseStep(env, input, false)),
    agentStepFor("tamper-agent-2", tamper, "tamper-parse", timeout),
    tool_("tamper-parse-2", (input) => steps.tamperParseStep(env, input, true)),
    tool_("prosecutor", () => steps.blindStep(env, "prosecutor")),
    tool_("intruder", () => steps.blindStep(env, "intruder")),
    tool_("witness", () => steps.witnessStep(env)),
    agentStepFor("judge-agent", judge, "witness", timeout),
    tool_("judge-parse", (input) => steps.judgeParseStep(env, input, false)),
    agentStepFor("judge-agent-2", judge, "judge-parse", timeout),
    tool_("judge-parse-2", (input) => steps.judgeParseStep(env, input, true)),
    tool_("weigh", () => steps.weighStep(env)),
    tool_("disputed", () => steps.disputedStep(env)),
    tool_("meaning", () => steps.meaningStep(env)),
    tool_("broken", () => steps.brokenStep(env)),
  ];
  for (let round = 1; round <= steps.FIX_ROUNDS; round++) {
    list.push(tool_(`fixer-${round}`, () => steps.fixerStep(env, round)), tool_(`gate-${round}`, () => steps.gateStep(env, round)));
  }
  list.push(tool_("finish", () => steps.finishStep(env)));
  return { stepsOut: list, edges: edgesFor() };
}

function edgesFor(): AgentWorkflowEdge[] {
  const edges: AgentWorkflowEdge[] = [];
  const when = (from: string, to: string, route: string) => edges.push(workflowEdge(from, to, { id: `${from}:${route}->${to}`, condition: { path: "output.content.route", equals: route } }));
  const always = (from: string, to: string) => edges.push(workflowEdge(from, to, { id: `${from}->${to}` }));
  when("docket", "tamper-rules", "next");
  when("tamper-rules", "tamper-agent", "next");
  always("tamper-agent", "tamper-parse");
  when("tamper-parse", "prosecutor", "next");
  when("tamper-parse", "tamper-agent-2", "retry");
  always("tamper-agent-2", "tamper-parse-2");
  when("tamper-parse-2", "prosecutor", "next");
  when("prosecutor", "intruder", "next");
  when("intruder", "witness", "next");
  when("witness", "meaning", "meaning");
  when("witness", "judge-agent", "judge");
  always("judge-agent", "judge-parse");
  when("judge-parse", "weigh", "next");
  when("judge-parse", "judge-agent-2", "retry");
  always("judge-agent-2", "judge-parse-2");
  when("judge-parse-2", "weigh", "next");
  when("weigh", "broken", "broken");
  when("weigh", "disputed", "disputed");
  when("weigh", "meaning", "meaning");
  when("meaning", "finish", "next");
  when("disputed", "finish", "next");
  when("broken", "fixer-1", "fix");
  when("broken", "finish", "next");
  for (let round = 1; round <= steps.FIX_ROUNDS; round++) {
    when(`fixer-${round}`, `gate-${round}`, "gate");
    when(`fixer-${round}`, "finish", "next");
    when(`gate-${round}`, "finish", "next");
    if (round < steps.FIX_ROUNDS) {
      when(`fixer-${round}`, `fixer-${round + 1}`, "retry");
      when(`gate-${round}`, `fixer-${round + 1}`, "retry");
    }
  }
  for (const from of ["docket", "tamper-rules", "tamper-parse", "tamper-parse-2", "prosecutor", "intruder", "witness", "judge-parse", "judge-parse-2", "weigh", "meaning", "broken"]) when(from, "finish", "stop");
  for (let round = 1; round <= steps.FIX_ROUNDS; round++) {
    when(`fixer-${round}`, "finish", "stop");
    when(`gate-${round}`, "finish", "stop");
  }
  return edges;
}

function loadSaved(ctx: NightContext, caseId: string): Saved | undefined {
  const file = ctx.paths.checkpoint(caseId);
  try {
    const saved = readJson<Saved>(file);
    if (saved === undefined) return undefined;
    if (saved.version !== 1 || typeof saved.checkpoint?.id !== "string" || !isBoard(saved.board)) throw new Error("the checkpoint file has an unexpected shape");
    return saved;
  } catch (error) {
    ctx.log.append("STEP", `could not read the checkpoint, starting the case again: ${errorText(error)}`, { case: caseId, step: "checkpoint" });
    rmSync(file, { force: true });
    return undefined;
  }
}

function keepCheckpoints(ctx: NightContext, caseId: string, board: () => Board) {
  return (event: { kind: string; checkpoint?: AgentWorkflowCheckpoint }): void => {
    if (event.kind === "workflow.checkpointed" && event.checkpoint !== undefined) {
      writeJsonAtomic(ctx.paths.checkpoint(caseId), { version: 1, checkpoint: event.checkpoint, board: board() } satisfies Saved);
    }
  };
}

interface Attempt { result: CaseResult | null; failure: string | null }

async function runWorkflow(ctx: NightContext, env: StepEnv, options: Limits, saved: Saved | undefined): Promise<Attempt> {
  const providers = new ProviderRegistry().register(caseModel(env, ctx.model));
  const setup = build(env, options, ctx.model.id);
  const workflow = defineWorkflow({ name: `case-${env.caseId}`, steps: setup.stepsOut, edges: setup.edges, entryNodeIds: ["docket"], outputNodeId: "finish" });
  const registry = new ToolRegistry({ validateInput: false });
  for (const definition of workflow.tools) registry.register(definition);
  const runtime = new OmegaRuntime({ providers, tools: registry, autoTracing: false });
  const agents = [...new Map(workflow.agents.map((agent) => [(agent as AgentSpec).id, agent])).values()];
  const save = keepCheckpoints(ctx, env.caseId, () => env.board);
  const runner = new AgentWorkflowRunner({ runtime, agents: agents as AgentSpec[], journal: false, maxSupersteps: 200, onEvent: save });
  const input = { input: { caseId: env.caseId }, signal: AbortSignal.timeout(options.runTimeoutMs) };
  const output = saved === undefined ? await runner.run(workflow.workflow, input) : await runner.resume(workflow.workflow, input, { checkpoint: saved.checkpoint });
  if (env.board.result !== null) return { result: env.board.result, failure: null };
  const failed = output.steps.find((step) => step.status === "failed");
  return { result: null, failure: `${failed?.nodeId ?? "the workflow"} ${failed?.error ?? output.status}` };
}

function finished(saved: Saved | undefined): CaseResult | null {
  return saved !== undefined && saved.checkpoint.nextNodeIds.length === 0 ? saved.board.result : null;
}

function describeResume(saved: Saved): string {
  return `case=${saved.board.file?.caseId ?? "?"} next=${saved.checkpoint.nextNodeIds.join("+") || "none"} skipped=${saved.checkpoint.completedNodeIds.join(",") || "none"}`;
}

// One Omega workflow per case. The checkpoint is saved after every step, and a restart continues from it.
export async function runCase(ctx: NightContext, entry: DocketEntry, pass: number, options: CaseOptions = {}): Promise<CaseResult> {
  const caseId = caseIdFor(entry.pr, pass);
  const limits = { workLimitMs: options.workLimitMs ?? WORK_LIMIT_MS, stepTimeoutMs: options.stepTimeoutMs ?? STEP_TIMEOUT_MS, runTimeoutMs: options.runTimeoutMs ?? RUN_TIMEOUT_MS };
  const roles: steps.Roles = { ...steps.realRoles, ...options.roles };
  let saved = loadSaved(ctx, caseId);
  const done = finished(saved);
  if (done !== null) return done;
  for (let attempt = 0; attempt < 2; attempt++) {
    const board = saved?.board ?? newBoard(ctx.now().toISOString());
    const env: StepEnv = { ctx, entry, pass, board, caseId, roles };
    if (saved === undefined) ctx.log.append("CASE_START", `case=${caseId} pr=${entry.pr} pass=${pass}: ${entry.title}`, { case: caseId });
    else ctx.log.append("RESUMED", `${describeResume(saved).replace("case=?", `case=${caseId}`)}`, { case: caseId });
    try {
      const outcome = await runWorkflow(ctx, env, limits, saved);
      if (outcome.result !== null) return outcome.result;
      return unproven(env, `the workflow stopped: ${outcome.failure ?? "unknown"}`);
    } catch (error) {
      if (saved === undefined) return unproven(env, `the workflow failed: ${errorText(error)}`);
      ctx.log.append("STEP", `could not resume from the checkpoint, starting the case again: ${errorText(error)}`, { case: caseId, step: "checkpoint" });
      rmSync(ctx.paths.checkpoint(caseId), { force: true });
      saved = undefined;
    }
  }
  throw new Error(`case ${caseId} could not be run`);
}

// The workflow ended without its own finish step: record what is known as an unproven case.
function unproven(env: StepEnv, reason: string): CaseResult {
  const { ctx, board, entry, pass, caseId } = env;
  board.stop ??= reason;
  const result = toResult(board, entry, pass, caseId, ctx.now().toISOString());
  writeJsonAtomic(ctx.paths.result(caseId), result);
  ctx.log.append("VERDICT", `${caseId} ${result.verdict}: ${result.reason}`, { case: caseId, step: "finish" });
  return result;
}
