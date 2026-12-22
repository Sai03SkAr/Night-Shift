import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject } from "@future-agi/omega-core";
import type { NightContext } from "../context.ts";
import { sha256, writeJsonAtomic } from "../lib/files.ts";
import { fenced } from "../lib/model-json.ts";
import { withReceipt } from "../lib/receipts.ts";
import { buildCase, caseIdFor } from "../roles/docket.ts";
import { lockedTests, runFixer } from "../roles/fixer.ts";
import type { FixerResult } from "../roles/fixer.ts";
import { openDraft, runGatekeeper } from "../roles/gatekeeper.ts";
import { judgeInput, parseRulings, unruled } from "../roles/judge.ts";
import { checkMeaning } from "../roles/meaning.ts";
import { tamperInput, tamperRules, parseTamper } from "../roles/tamper.ts";
import { writeBlindSuite } from "../roles/blind-writer.ts";
import { runWitness, scrub } from "../roles/witness.ts";
import type { BlindRole, BlindSuite, DocketEntry, TamperFlag, TestOutcome, WitnessReport } from "../types.ts";
import { brokenReason, disputedReason, errorText, mergeFlags, needFile, provenReason, testKey, toResult, unprovenReason } from "./board.ts";
import type { Board } from "./board.ts";

export const FIX_ROUNDS = 3;
const CHECK_LINES = 30;

// The roles a case calls. Tests and the child-process test swap in fakes; everything else uses the real ones.
export interface Roles {
  buildCase: typeof buildCase;
  writeBlindSuite: typeof writeBlindSuite;
  runWitness: typeof runWitness;
  checkMeaning: typeof checkMeaning;
  runFixer: typeof runFixer;
  lockedTests: typeof lockedTests;
  runGatekeeper: typeof runGatekeeper;
  openDraft: typeof openDraft;
}

export const realRoles: Roles = { buildCase, writeBlindSuite, runWitness, checkMeaning, runFixer, lockedTests, runGatekeeper, openDraft };

export interface StepEnv { ctx: NightContext; entry: DocketEntry; pass: number; board: Board; caseId: string; roles: Roles }
export type Out = JsonObject & { route: string };

const BLIND_FILES: Record<BlindRole, string> = { prosecutor: "prosecutor.blind.test.ts", intruder: "intruder.blind.test.ts" };

function reused(env: StepEnv, step: string): (file: string) => void {
  return (file) => {
    env.ctx.log.append("RECEIPT_USED", `${step} was already done, using its receipt`, { case: env.caseId, step, data: { receipt: file.split("/").at(-1) ?? file } });
  };
}

// Ends the case. Before a verdict that means unproven; after "broken" it only means the fix did not finish.
export function halt(env: StepEnv, reason: string): Out {
  const { board } = env;
  if (board.verdict !== "broken") board.stop ??= reason;
  // A draft that waits for a person keeps its state and its note.
  else if (board.fix.state !== "needs_person") board.fix = { ...board.fix, state: board.fix.state === "ready" ? "ready" : "failed", note: reason };
  return { route: "stop" };
}

function retryPrompt(first: string, message: string): string {
  return `${first}\n\nYour previous answer could not be used: ${message}\nReply again with JSON only, in the shape described above.`;
}

function agentText(input: JsonObject): string {
  const content = input["content"];
  return typeof content === "string" ? content : "";
}

function whyUnusable(env: StepEnv, error: unknown): string {
  const modelError = env.board.modelError;
  env.board.modelError = null;
  return modelError === null ? errorText(error) : `the model call failed: ${modelError}`;
}

// ---- before the blind tests

export async function docketStep(env: StepEnv): Promise<Out> {
  const { ctx, entry, pass, board, caseId } = env;
  const input = { pr: entry.pr, pass, mergeSha: entry.mergeSha, parentSha: entry.parentSha };
  board.file = await withReceipt(ctx.paths.receipts(caseId), "docket", input, () => env.roles.buildCase(ctx, entry, pass), reused(env, "docket"));
  return { route: "next" };
}

export function tamperRulesStep(env: StepEnv): Out {
  const file = needFile(env.board);
  env.board.tamper = tamperRules(file);
  return { route: "next", prompt: tamperInput(file), ruleFlags: env.board.tamper.length };
}

export function tamperParseStep(env: StepEnv, input: JsonObject, final: boolean): Out {
  const file = needFile(env.board);
  const dropped: TamperFlag[] = [];
  try {
    const found = parseTamper(agentText(input), file, (flag) => dropped.push(flag));
    for (const flag of dropped) env.ctx.log.append("STEP", `dropped a tamper flag whose quote is not in the diff: ${flag.reason.slice(0, 120)}`, { case: env.caseId, step: "tamper" });
    env.board.tamper = mergeFlags(env.board.tamper, found);
    return { route: "next", agentFlags: found.length };
  } catch (error) {
    const message = whyUnusable(env, error);
    if (final) return halt(env, `the tamper scout's answer could not be used after a second try: ${message}`);
    return { route: "retry", prompt2: retryPrompt(tamperInput(file), message) };
  }
}

// ---- the blind tests

// Suites written by earlier passes, so a cross-examination looks at what they did not.
function earlierSuites(env: StepEnv): BlindSuite[] {
  const found: BlindSuite[] = [];
  for (let pass = 0; pass < env.pass; pass++) {
    const dir = env.ctx.paths.evidence(caseIdFor(env.entry.pr, pass));
    for (const role of ["prosecutor", "intruder"] as const) {
      const path = join(dir, BLIND_FILES[role]);
      if (!existsSync(path)) continue;
      const code = readFileSync(path, "utf8");
      if (code !== "") found.push({ role, file: `alibi-${role}.test.ts`, sha256: sha256(code), code, deniedAttempts: 0, leak: null });
    }
  }
  return found;
}

export async function blindStep(env: StepEnv, role: BlindRole): Promise<Out> {
  const { ctx, board } = env;
  const { costUsd, ...suite } = await env.roles.writeBlindSuite(ctx, needFile(board), role, earlierSuites(env));
  board.costUsd += costUsd;
  board.rooms.total += 1;
  board.rooms.deniedAttempts += suite.deniedAttempts;
  if (suite.leak !== null) return halt(env, `the ${role} blind room leaked (${suite.leak}), so its tests were thrown away and nothing can be proven this pass`);
  board.rooms.clean += 1;
  board.suites.push(suite);
  return { route: "next", role, bytes: suite.code.length };
}

// ---- the witness

class WitnessError extends Error {}

function isFlaky(outcome: TestOutcome): boolean {
  return outcome.parent === "flaky" || outcome.merge === "flaky" || outcome.main === "flaky";
}

function dropFlaky(env: StepEnv, report: WitnessReport): void {
  for (const outcome of report.outcomes.filter(isFlaky)) {
    env.board.dropped.push(testKey(outcome));
    env.ctx.log.append("STEP", `dropped flaky test ${testKey(outcome)}`, { case: env.caseId, step: "witness" });
  }
}

export function keptOutcomes(board: Board): TestOutcome[] {
  const dropped = new Set(board.dropped);
  return (board.report?.outcomes ?? []).filter((outcome) => !dropped.has(testKey(outcome)));
}

export async function witnessStep(env: StepEnv): Promise<Out> {
  const { ctx, board, caseId } = env;
  const file = needFile(board);
  const input = { mergeSha: file.mergeSha, parentSha: file.parentSha, suites: board.suites.map((suite) => suite.sha256) };
  let report: WitnessReport;
  try {
    report = await withReceipt(ctx.paths.receipts(caseId), "witness", input, async () => {
      const found = await env.roles.runWitness(ctx, file, board.suites);
      if (found.error !== null) throw new WitnessError(found.error);
      return found;
    }, reused(env, "witness"));
  } catch (error) {
    if (error instanceof WitnessError) return halt(env, `the blind tests could not be run: ${error.message}`);
    throw error;
  }
  board.report = report;
  dropFlaky(env, report);
  board.failed = keptOutcomes(board).filter((outcome) => outcome.merge === "fail");
  if (board.failed.length === 0) return { route: "meaning", tests: report.outcomes.length };
  return { route: "judge", tests: report.outcomes.length, failed: board.failed.length, prompt: judgeInput(file, board.suites, board.failed) };
}

// ---- the judge

export function judgeParseStep(env: StepEnv, input: JsonObject, final: boolean): Out {
  const file = needFile(env.board);
  try {
    const answer = agentText(input);
    const rulings = parseRulings(answer, file, env.board.failed);
    const missing = final ? [] : unruled(answer, env.board.failed);
    if (missing.length > 0) {
      const names = missing.map((outcome) => `${JSON.stringify(outcome.name)} (${outcome.role})`).join(", ");
      return { route: "retry", prompt2: retryPrompt(judgeInput(file, env.board.suites, env.board.failed), `it has no ruling for these failed tests: ${names}. Give one for every failed test.`) };
    }
    env.board.rulings = rulings;
    return { route: "next", rulings: rulings.length };
  } catch (error) {
    const message = whyUnusable(env, error);
    if (final) return halt(env, `the judge's answer could not be used after a second try: ${message}`);
    return { route: "retry", prompt2: retryPrompt(judgeInput(file, env.board.suites, env.board.failed), message) };
  }
}

function outcomeOf(board: Board, role: string, test: string): TestOutcome | undefined {
  return board.failed.find((outcome) => outcome.role === role && outcome.name === test);
}

export function weighStep(env: StepEnv): Out {
  const { board } = env;
  const wrong = board.rulings.filter((ruling) => ruling.decision === "code_wrong");
  if (wrong.length > 0) return { route: "broken", codeWrong: wrong.length };
  if (board.rulings.some((ruling) => ruling.decision === "unclear")) return { route: "disputed" };
  for (const ruling of board.rulings) board.dropped.push(`${ruling.role}::${ruling.test}`);
  env.ctx.log.append("STEP", `dropped ${board.rulings.length} test(s) the judge ruled wrong, then checking what the rest prove`, { case: env.caseId, step: "weigh" });
  return { route: "meaning", dropped: board.rulings.length };
}

export function disputedStep(env: StepEnv): Out {
  env.board.verdict = "disputed";
  env.board.reason = disputedReason(env.board.rulings);
  return { route: "next" };
}

// ---- the verdict without a fix

export async function meaningStep(env: StepEnv): Promise<Out> {
  const { ctx, board, caseId } = env;
  const file = needFile(board);
  const report: WitnessReport = { outcomes: keptOutcomes(board), error: null };
  const input = { mergeSha: file.mergeSha, suites: board.suites.map((suite) => suite.sha256), outcomes: report.outcomes.map((o) => [testKey(o), o.parent, o.merge, o.main]) };
  const meaning = await withReceipt(ctx.paths.receipts(caseId), "meaning", input, () => env.roles.checkMeaning(ctx, file, board.suites, report), reused(env, "meaning"));
  board.meaning = meaning;
  board.verdict = meaning.meaningful ? "proven" : "unproven";
  board.reason = meaning.meaningful ? provenReason(report.outcomes.length, meaning) : unprovenReason(meaning);
  return { route: "next", meaningful: meaning.meaningful };
}

// ---- broken, and the fix

export function brokenStep(env: StepEnv): Out {
  const { board } = env;
  board.verdict = "broken";
  board.reason = brokenReason(board.rulings);
  const wrong = board.rulings.filter((ruling) => ruling.decision === "code_wrong");
  board.confirmed = wrong.map((ruling) => outcomeOf(board, ruling.role, ruling.test)).filter((outcome) => outcome?.main === "fail") as TestOutcome[];
  if (board.confirmed.length === 0) {
    board.fix = { state: "already_fixed", rounds: 0, prUrl: null, gate: null, note: "the failing tests pass on today's main, so the break was already fixed" };
    return { route: "next", fix: "already_fixed" };
  }
  const confirmed = new Set(board.confirmed.map(testKey));
  board.dropped.push(...board.failed.map(testKey).filter((key) => !confirmed.has(key)));
  return { route: "fix", confirmed: board.confirmed.length };
}

function fixTitle(env: StepEnv): string {
  return `Fix PR #${env.entry.pr}: ${env.entry.title}`.slice(0, 120);
}

function fixBody(env: StepEnv): string {
  const lines = env.board.confirmed.map((outcome) => `- \`${outcome.name}\` (${outcome.role})`);
  return [
    `Alibi found that PR #${env.entry.pr} breaks a promise it made.`,
    "",
    env.board.reason,
    "",
    "Blind tests written without seeing the code, now locked in `tests/blind/`:",
    ...lines,
    "",
    "Written by Tirion and checked by Alibi. A person decides whether to merge.",
  ].join("\n");
}

function decisionBody(env: StepEnv, checkOutput: string): string {
  const lines = scrub(checkOutput, env.ctx.paths.tree(env.caseId, "fix")).split("\n").slice(-CHECK_LINES);
  return [
    fixBody(env),
    "**This needs a decision.** The locked tests pass with this change, but an existing test expects the opposite, so the full test suite fails.",
    fenced("Last lines of the check output", lines.join("\n")),
    "A person must decide which test is right.",
  ].join("\n\n");
}

// Safe to run again after a restart: the fixer returns its receipt, and an open pull request is reused.
async function askPerson(env: StepEnv, round: number, result: FixerResult): Promise<Out> {
  const { ctx, board } = env;
  board.commit = { sha: result.sha, branch: result.branch };
  const pr = await env.roles.openDraft(ctx, { branch: result.branch, dir: ctx.paths.tree(env.caseId, "fix"), title: fixTitle(env), body: decisionBody(env, result.note) });
  const note = "An existing test expects the opposite of the locked tests, so the fix is in a draft pull request. A person must decide which test is right.";
  board.fix = { state: "needs_person", rounds: round, prUrl: pr.url, gate: null, note };
  return { route: "next", round };
}

export async function fixerStep(env: StepEnv, round: number): Promise<Out> {
  const { ctx, board } = env;
  const result = await env.roles.runFixer(ctx, needFile(board), board.suites, board.confirmed, round, board.issues, board.dropped);
  board.costUsd += result.costUsd;
  board.fix = { ...board.fix, rounds: round, note: result.note };
  if (result.ok) {
    board.commit = { sha: result.sha, branch: result.branch };
    return { route: "gate", round, sha: result.sha };
  }
  if (result.conflict) {
    // The first conflict gets another round, in case the fix itself broke the existing test.
    if (result.sha !== "" && (board.conflicted || round === FIX_ROUNDS)) return askPerson(env, round, result);
    board.conflicted = true;
  }
  if (round < FIX_ROUNDS) return { route: "retry", round };
  board.fix.state = "failed";
  return { route: "next", round };
}

export async function gateStep(env: StepEnv, round: number): Promise<Out> {
  const { ctx, board } = env;
  const { commit } = board;
  if (commit === null) throw new Error("there is no fix commit to check");
  const file = needFile(board);
  const locked = await env.roles.lockedTests(file, board.suites, board.confirmed, board.dropped);
  const gate = await env.roles.runGatekeeper(ctx, { branch: commit.branch, dir: ctx.paths.tree(env.caseId, "fix"), sha: commit.sha, title: fixTitle(env), body: fixBody(env), lockedTests: locked });
  board.fix = { ...board.fix, gate: gate.status, prUrl: gate.url ?? board.fix.prUrl };
  if (gate.status === "green") {
    board.fix = { ...board.fix, state: "ready", note: `pull request ${gate.url ?? ""} passed the SonarQube gate and is ready for review`.replace("  ", " ") };
    return { route: "next", round, gate: "green" };
  }
  board.issues = gate.issues;
  board.fix.note = gate.status === "red" ? `SonarQube gate red: ${gate.conditions.join("; ")}` : "SonarQube gave no answer for the fix commit, so it was not marked ready";
  if (gate.status === "red" && round < FIX_ROUNDS) return { route: "retry", round, gate: "red" };
  board.fix.state = "failed";
  return { route: "next", round, gate: gate.status };
}

// ---- the end

export function finishStep(env: StepEnv): Out {
  const { ctx, board, entry, pass, caseId } = env;
  const result = toResult(board, entry, pass, caseId, ctx.now().toISOString());
  writeJsonAtomic(ctx.paths.result(caseId), result);
  board.result = result;
  ctx.log.append("VERDICT", `${caseId} ${result.verdict}: ${result.reason}`, { case: caseId, step: "finish", data: { verdict: result.verdict, fix: result.fix.state, costUsd: result.costUsd } });
  return { route: "done", verdict: result.verdict };
}
