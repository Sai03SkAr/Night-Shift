import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NightContext } from "../src/context.ts";
import { run } from "../src/lib/exec.ts";
import type { GitHub, MergedPr } from "../src/lib/github.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { buildCase, caseIdFor, docketEntries, freezeDocket } from "../src/roles/docket.ts";
import { tempDir } from "./helpers.ts";

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
}

async function commitAll(dir: string, message: string): Promise<string> {
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

// base -> squash (a squash merge) -> side branch merged with a merge commit.
async function history() {
  const dir = tempDir();
  await git(dir, "init", "-q", "-b", "main");
  write(dir, "API.md", "api before");
  write(dir, "SECURITY.md", "security before");
  write(dir, "src/a.ts", "export const a = 1;\n");
  const base = await commitAll(dir, "base");
  write(dir, "src/a.ts", "export const a = 2;\n");
  write(dir, "API.md", "api after squash");
  const squash = await commitAll(dir, "squash merge of PR 1");
  await git(dir, "checkout", "-q", "-b", "side");
  write(dir, "src/b.ts", "export const b = 3;\n");
  const sideHead = await commitAll(dir, "work on a side branch");
  await git(dir, "checkout", "-q", "main");
  await git(dir, "merge", "-q", "--no-ff", "-m", "merge PR 2", "side");
  const merge = await git(dir, "rev-parse", "HEAD");
  return { dir, base, squash, sideHead, merge };
}

const pr = (number: number, extra: Partial<MergedPr>): MergedPr => ({ number, title: `PR ${number}`, body: "", mergedAt: `2026-01-0${number}T00:00:00Z`, headSha: `head${number}`, mergeSha: "", issue: null, ...extra });

function world(dir: string, merged: MergedPr[], issues: Record<number, { title: string; body: string }> = {}) {
  const root = tempDir();
  const paths = buildPaths("run1", { ALIBI_HOME: join(root, "home") }, join(root, "repo"));
  const log = new Log({ file: paths.logJsonl, quiet: true });
  const asked = { merged: 0 };
  const github = {
    mergedPrs: () => {
      asked.merged += 1;
      return Promise.resolve(merged);
    },
    issue: (_repo: string, number: number) => {
      const found = issues[number];
      return found === undefined ? Promise.reject(new Error("no such issue")) : Promise.resolve(found);
    },
  } as unknown as GitHub;
  const ctx = { paths, log, github, target: { repo: "acme/shop", dir, sonarKey: "acme_shop" } } as unknown as NightContext;
  return { ctx, paths, asked, logText: () => readFileSync(paths.logJsonl, "utf8") };
}

describe("caseIdFor", () => {
  it("names the first pass pr-<n> and cross-examination pass k pr-<n>-x<k>", () => {
    expect(caseIdFor(7, 0)).toBe("pr-7");
    expect(caseIdFor(7, 1)).toBe("pr-7-x1");
    expect(caseIdFor(7, 3)).toBe("pr-7-x3");
  });
});

describe("docketEntries", () => {
  it("uses the first parent for a squash merge and for a merge commit, oldest merge first", async () => {
    const h = await history();
    const w = world(h.dir, [
      pr(2, { mergeSha: h.merge, headSha: h.sideHead, issue: 5 }),
      pr(1, { mergeSha: h.squash }),
    ]);
    const entries = await docketEntries(w.ctx);
    expect(entries.map((entry) => entry.pr)).toEqual([1, 2]);
    expect(entries[0]).toEqual({ pr: 1, title: "PR 1", mergedAt: "2026-01-01T00:00:00Z", headSha: "head1", mergeSha: h.squash, parentSha: h.base, issue: null });
    expect(entries[1]?.parentSha).toBe(h.squash);
    expect(entries[1]?.issue).toBe(5);
  });

  it("skips and logs a pull request whose merge commit is unknown, empty or the root commit", async () => {
    const h = await history();
    const w = world(h.dir, [
      pr(1, { mergeSha: "" }),
      pr(2, { mergeSha: "deadbeefdeadbeef" }),
      pr(3, { mergeSha: h.base }),
      pr(4, { mergeSha: "--output=x" }),
      pr(5, { mergeSha: h.squash }),
    ]);
    const entries = await docketEntries(w.ctx);
    expect(entries.map((entry) => entry.pr)).toEqual([5]);
    const skipped = w.logText().split("\n").filter((line) => line.includes("skipped PR"));
    expect(skipped).toHaveLength(4);
  });
});

describe("freezeDocket", () => {
  it("writes the docket once and returns the frozen file afterwards without asking GitHub again", async () => {
    const h = await history();
    const w = world(h.dir, [pr(1, { mergeSha: h.squash })]);
    const first = await freezeDocket(w.ctx);
    expect(first).toHaveLength(1);
    expect(JSON.parse(readFileSync(w.paths.docket, "utf8"))).toEqual(first);
    const later = world(h.dir, [pr(1, { mergeSha: h.squash }), pr(2, { mergeSha: h.merge })]);
    const again = await freezeDocket({ ...later.ctx, paths: w.paths });
    expect(again).toEqual(first);
    expect(later.asked.merged).toBe(0);
  });
});

describe("buildCase", () => {
  it("builds the case from the issue and the parent commit's documents", async () => {
    const h = await history();
    const merged = pr(1, { mergeSha: h.squash, issue: 9, body: "Closes #9. I made a go faster." });
    const w = world(h.dir, [merged], { 9: { title: "Make a bigger", body: "a must be 2" } });
    const [entry] = await docketEntries(w.ctx);
    if (entry === undefined) throw new Error("no entry");
    const file = await buildCase(w.ctx, entry, 0);
    expect(file.caseId).toBe("pr-1");
    expect(file.pass).toBe(0);
    expect(file.promise).toBe("# Make a bigger\n\na must be 2\n");
    expect(file.claim).toBe("Closes #9. I made a go faster.");
    expect(file.apiDoc).toBe("api before");
    expect(file.securityDoc).toBe("security before");
    expect(file.changedFiles.sort()).toEqual(["API.md", "src/a.ts"]);
    expect(file.diff).toContain("+export const a = 2;");
    expect((await buildCase(w.ctx, entry, 2)).caseId).toBe("pr-1-x2");
  });

  it("notes that the pull request text stands in when there is no issue", async () => {
    const h = await history();
    const w = world(h.dir, [pr(1, { mergeSha: h.squash, body: "Makes a bigger" })]);
    const [entry] = await docketEntries(w.ctx);
    if (entry === undefined) throw new Error("no entry");
    const file = await buildCase(w.ctx, entry, 0);
    expect(file.promise).toContain("no linked issue");
    expect(file.promise).toContain("# PR 1\n\nMakes a bigger");
  });

  it("falls back to the pull request text and logs when the issue cannot be read", async () => {
    const h = await history();
    const w = world(h.dir, [pr(1, { mergeSha: h.squash, issue: 99, body: "Fixes #99" })]);
    const [entry] = await docketEntries(w.ctx);
    if (entry === undefined) throw new Error("no entry");
    const file = await buildCase(w.ctx, entry, 0);
    expect(file.promise).toContain("no linked issue");
    expect(w.logText()).toContain("issue #99 could not be read");
  });

  it("uses empty documents when the parent commit has none", async () => {
    const h = await history();
    const w = world(h.dir, [pr(2, { mergeSha: h.merge })]);
    const [entry] = await docketEntries(w.ctx);
    if (entry === undefined) throw new Error("no entry");
    await git(h.dir, "rm", "-q", "API.md", "SECURITY.md");
    const stripped = await commitAll(h.dir, "drop the documents");
    const custom = { ...entry, parentSha: stripped };
    const file = await buildCase(w.ctx, custom, 0);
    expect(file.apiDoc).toBe("");
    expect(file.securityDoc).toBe("");
    expect(file.claim).toBe("");
  });
});
