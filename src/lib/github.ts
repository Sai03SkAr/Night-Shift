import { DEFAULT_GH_BIN } from "./defaults.ts";
import { run } from "./exec.ts";
import { redact } from "./paths.ts";
import { credentialArgs, git, remoteUrl } from "./target.ts";

export interface MergedPr { number: number; title: string; body: string; mergedAt: string; headSha: string; mergeSha: string; issue: number | null }
export interface OpenPr { number: number; url: string; isDraft: boolean; headSha: string }
export interface GitHub {
  mergedPrs(repo: string): Promise<MergedPr[]>;
  issue(repo: string, number: number): Promise<{ title: string; body: string }>;
  findOpenPr(repo: string, branch: string): Promise<OpenPr | null>;
  createDraftPr(repo: string, input: { branch: string; title: string; body: string }): Promise<OpenPr>;
  markReady(repo: string, number: number): Promise<void>;
  updateBody(repo: string, number: number, body: string): Promise<void>;
  push(dir: string, repo: string, branch: string): Promise<void>;
}

type Json = Record<string, unknown>;

export const BRANCH_PREFIX = "alibi/";
const LIST_LIMIT = "200";
const CLOSING = /\b(?:closes|fixes)\s+#(\d+)/i;

export function issueNumber(body: string): number | null {
  const found = CLOSING.exec(body);
  return found?.[1] === undefined ? null : Number(found[1]);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function toMerged(item: unknown): MergedPr {
  const pr = record(item);
  const body = text(pr["body"]);
  return {
    number: Number(pr["number"]),
    title: text(pr["title"]),
    body,
    mergedAt: text(pr["mergedAt"]),
    headSha: text(pr["headRefOid"]),
    mergeSha: text(record(pr["mergeCommit"])["oid"]),
    issue: issueNumber(body),
  };
}

function toOpen(item: unknown): OpenPr {
  const pr = record(item);
  return { number: Number(pr["number"]), url: text(pr["url"]), isDraft: pr["isDraft"] === true, headSha: text(pr["headRefOid"]) };
}

export function createGitHub(env: NodeJS.ProcessEnv): GitHub {
  const bin = env["ALIBI_GH_BIN"] ?? DEFAULT_GH_BIN;

  async function gh(args: string[], input?: string): Promise<string> {
    // Stdin is always closed, so a program that reads it ends instead of waiting for input that never comes.
    const result = await run(bin, args, { env, timeoutMs: 120_000, input: input ?? "" });
    if (result.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed (${result.code}): ${redact(result.stderr.trim())}`);
    return result.stdout;
  }

  async function ghList(args: string[]): Promise<unknown[]> {
    const parsed: unknown = JSON.parse(await gh(args));
    if (!Array.isArray(parsed)) throw new Error(`gh ${args.slice(0, 2).join(" ")} did not answer with a list`);
    return parsed;
  }

  async function findOpenPr(repo: string, branch: string): Promise<OpenPr | null> {
    const list = await ghList(["pr", "list", "--repo", repo, "--head", branch, "--state", "open", "--limit", LIST_LIMIT, "--json", "number,url,isDraft,headRefOid"]);
    const [first] = list;
    return first === undefined ? null : toOpen(first);
  }

  const credentials = credentialArgs(bin);

  async function remoteHead(dir: string, url: string, branch: string): Promise<string> {
    const out = await git(dir, [...credentials, "ls-remote", url, `refs/heads/${branch}`]);
    return out.split(/\s/)[0] ?? "";
  }

  return {
    async mergedPrs(repo) {
      const list = await ghList(["pr", "list", "--repo", repo, "--state", "merged", "--base", "main", "--limit", LIST_LIMIT, "--json", "number,title,body,mergedAt,headRefName,headRefOid,mergeCommit"]);
      return list
        .filter((item) => !text(record(item)["headRefName"]).startsWith(BRANCH_PREFIX))
        .map(toMerged)
        .sort((a, b) => a.mergedAt.localeCompare(b.mergedAt));
    },
    async issue(repo, number) {
      const found = record(JSON.parse(await gh(["issue", "view", String(number), "--repo", repo, "--json", "title,body"])));
      return { title: text(found["title"]), body: text(found["body"]) };
    },
    findOpenPr,
    async createDraftPr(repo, input) {
      await gh(["pr", "create", "--repo", repo, "--draft", "--base", "main", "--head", input.branch, "--title", input.title, "--body-file", "-"], input.body);
      const created = await findOpenPr(repo, input.branch);
      if (created === null) throw new Error(`created a draft pull request for ${input.branch} but could not find it`);
      return created;
    },
    async markReady(repo, number) {
      await gh(["pr", "ready", String(number), "--repo", repo]);
    },
    async updateBody(repo, number, body) {
      await gh(["pr", "edit", String(number), "--repo", repo, "--body-file", "-"], body);
    },
    async push(dir, repo, branch) {
      if (!branch.startsWith(BRANCH_PREFIX)) throw new Error(`refusing to push ${branch}: only ${BRANCH_PREFIX}* branches may be pushed`);
      const url = remoteUrl(repo);
      const local = (await git(dir, ["rev-parse", "HEAD"])).trim();
      const remote = await remoteHead(dir, url, branch);
      if (remote === local) return;
      await git(dir, [...credentials, "push", `--force-with-lease=refs/heads/${branch}:${remote}`, url, `HEAD:refs/heads/${branch}`]);
    },
  };
}
