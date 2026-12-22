import type { NightContext } from "../context.ts";
import { readJson, writeJsonAtomic } from "../lib/files.ts";
import { git } from "../lib/target.ts";
import type { CaseFile, DocketEntry } from "../types.ts";

const SHA = /^[0-9a-f]{7,64}$/i;
const NO_ISSUE = "(This change has no linked issue, so the pull request's own title and description stand in for the promise.)";

// The first parent works for a squash merge and for a merge commit alike. Null when the commit is unknown or has no parent.
async function firstParent(ctx: NightContext, sha: string): Promise<string | null> {
  if (!SHA.test(sha)) return null;
  try {
    return (await git(ctx.target.dir, ["rev-parse", "--verify", `${sha}^1`])).trim();
  } catch {
    return null;
  }
}

// Every merged pull request, oldest merge first, with the commit it was merged onto.
export async function docketEntries(ctx: NightContext): Promise<DocketEntry[]> {
  const merged = await ctx.github.mergedPrs(ctx.target.repo);
  const entries: DocketEntry[] = [];
  for (const pr of [...merged].sort((a, b) => a.mergedAt.localeCompare(b.mergedAt))) {
    const parentSha = await firstParent(ctx, pr.mergeSha);
    if (parentSha === null) {
      ctx.log.append("STEP", `skipped PR #${pr.number}: its merge commit is missing or has no parent`, { step: "docket", data: { pr: pr.number } });
      continue;
    }
    entries.push({ pr: pr.number, title: pr.title, mergedAt: pr.mergedAt, headSha: pr.headSha, mergeSha: pr.mergeSha, parentSha, issue: pr.issue });
  }
  return entries;
}

// The docket is built once. A frozen docket on disk is returned as it is, never rebuilt.
export async function freezeDocket(ctx: NightContext): Promise<DocketEntry[]> {
  const frozen = readJson<DocketEntry[]>(ctx.paths.docket);
  if (frozen !== undefined) return frozen;
  const entries = await docketEntries(ctx);
  writeJsonAtomic(ctx.paths.docket, entries);
  ctx.log.append("STEP", `docket frozen with ${entries.length} merged pull requests`, { step: "docket", data: { count: entries.length } });
  return entries;
}

async function showFile(ctx: NightContext, sha: string, name: string): Promise<string> {
  try {
    return await git(ctx.target.dir, ["show", `${sha}:${name}`]);
  } catch {
    return "";
  }
}

async function promiseText(ctx: NightContext, entry: DocketEntry, prBody: string): Promise<string> {
  if (entry.issue !== null) {
    try {
      const issue = await ctx.github.issue(ctx.target.repo, entry.issue);
      return `# ${issue.title}\n\n${issue.body}\n`;
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      ctx.log.append("STEP", `issue #${entry.issue} could not be read, using the pull request text: ${why}`, { step: "docket", data: { pr: entry.pr } });
    }
  }
  return `${NO_ISSUE}\n\n# ${entry.title}\n\n${prBody}\n`;
}

// pass 0 is the first pass; pass k is cross-examination pass k.
export function caseIdFor(pr: number, pass: number): string {
  return pass <= 0 ? `pr-${pr}` : `pr-${pr}-x${pass}`;
}

export async function buildCase(ctx: NightContext, entry: DocketEntry, pass: number): Promise<CaseFile> {
  const merged = await ctx.github.mergedPrs(ctx.target.repo);
  const claim = merged.find((pr) => pr.number === entry.pr)?.body ?? "";
  const range = [entry.parentSha, entry.mergeSha];
  const diff = await git(ctx.target.dir, ["diff", "--no-color", "--no-ext-diff", ...range]);
  const names = await git(ctx.target.dir, ["diff", "--name-only", ...range]);
  return {
    ...entry,
    caseId: caseIdFor(entry.pr, pass),
    pass,
    promise: await promiseText(ctx, entry, claim),
    claim,
    diff,
    changedFiles: names.split("\n").filter((name) => name !== ""),
    apiDoc: await showFile(ctx, entry.parentSha, "API.md"),
    securityDoc: await showFile(ctx, entry.parentSha, "SECURITY.md"),
  };
}
