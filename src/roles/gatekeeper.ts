import type { NightContext } from "../context.ts";
import { run } from "../lib/exec.ts";
import { sha256 } from "../lib/files.ts";
import type { OpenPr } from "../lib/github.ts";
import type { GateResult } from "../types.ts";

export interface DraftInput { branch: string; dir: string; title: string; body: string }
export interface GatekeeperInput extends DraftInput { sha: string; lockedTests: Record<string, string> }

const POLL_MS = 15_000;
const LIMIT_MS = 10 * 60_000;

// Look before acting: an open pull request for the branch is reused, never duplicated.
async function findOrCreatePr(ctx: NightContext, input: DraftInput): Promise<OpenPr> {
  const repo = ctx.target.repo;
  const existing = await ctx.github.findOpenPr(repo, input.branch);
  if (existing !== null) return existing;
  return ctx.github.createDraftPr(repo, { branch: input.branch, title: input.title, body: input.body });
}

type Verdict = { status: "OK" | "ERROR"; conditions: string[] } | null;

// Waits until SonarQube has analysed exactly our commit and gives a real answer. An older result does not count.
async function waitForGate(ctx: NightContext, key: string, pr: number, sha: string): Promise<Verdict> {
  const deadline = ctx.now().getTime() + LIMIT_MS;
  for (;;) {
    const analysed = await ctx.sonar.analysedCommit(key, pr);
    if (analysed?.toLowerCase() === sha.toLowerCase()) {
      const gate = await ctx.sonar.gate(key, pr);
      if (gate.status !== "NONE") return { status: gate.status, conditions: gate.conditions };
    }
    if (ctx.now().getTime() >= deadline) return null;
    await ctx.sleep(POLL_MS);
  }
}

// The hashes are checked on the commit that was pushed, not on the working folder.
async function changedTests(input: GatekeeperInput): Promise<string[]> {
  const changed: string[] = [];
  for (const [path, hash] of Object.entries(input.lockedTests)) {
    const shown = await run("git", ["show", `${input.sha}:${path}`], { cwd: input.dir });
    if (shown.code !== 0 || sha256(shown.stdout) !== hash) changed.push(path);
  }
  return changed;
}

// The draft state is read again first, so a second run after a crash does not ask twice.
async function markReady(ctx: NightContext, input: GatekeeperInput, pr: OpenPr): Promise<void> {
  const current = await ctx.github.findOpenPr(ctx.target.repo, input.branch);
  if (current === null) throw new Error(`pull request #${pr.number} is no longer open, so it cannot be marked ready`);
  if (current.isDraft) await ctx.github.markReady(ctx.target.repo, current.number);
  ctx.log.append("PR_READY", `pull request #${current.number} is ready for a person to review`, { step: "gatekeeper", data: { pr: current.number, sha: input.sha } });
}

// For a fix only a person can judge: pushed and left as a draft, with no wait for SonarQube.
export async function openDraft(ctx: NightContext, input: DraftInput): Promise<OpenPr> {
  await ctx.github.push(input.dir, ctx.target.repo, input.branch);
  const pr = await findOrCreatePr(ctx, input);
  // A pull request that was already open still has its old text.
  await ctx.github.updateBody(ctx.target.repo, pr.number, input.body);
  ctx.log.append("STEP", `pull request #${pr.number} stays a draft until a person decides`, { step: "gatekeeper", data: { pr: pr.number } });
  return pr;
}

export async function runGatekeeper(ctx: NightContext, input: GatekeeperInput): Promise<GateResult> {
  await ctx.github.push(input.dir, ctx.target.repo, input.branch);
  const pr = await findOrCreatePr(ctx, input);
  const base = { prNumber: pr.number, url: pr.url, sha: input.sha };
  const verdict = await waitForGate(ctx, ctx.target.sonarKey, pr.number, input.sha);
  if (verdict === null) {
    ctx.log.append("GATE", `SonarQube did not answer for ${input.sha.slice(0, 10)} within 10 minutes`, { step: "gatekeeper", data: { pr: pr.number } });
    return { ...base, status: "no_answer", issues: [], conditions: [] };
  }
  ctx.log.append("GATE", `quality gate ${verdict.status} for pull request #${pr.number}`, { step: "gatekeeper", data: { pr: pr.number, conditions: verdict.conditions } });
  if (verdict.status === "ERROR") {
    const issues = await ctx.sonar.issues(ctx.target.sonarKey, pr.number);
    return { ...base, status: "red", issues, conditions: verdict.conditions };
  }
  const changed = await changedTests(input);
  if (changed.length > 0) throw new Error(`the blind tests changed in the pushed commit, so the pull request stays a draft: ${changed.join(", ")}`);
  await markReady(ctx, input, pr);
  return { ...base, status: "green", issues: [], conditions: [] };
}
