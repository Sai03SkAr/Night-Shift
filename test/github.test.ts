import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createGitHub, issueNumber } from "../src/lib/github.ts";
import { tempDir } from "./helpers.ts";

// A stand-in gh: records its arguments and input, and answers from answers.json by "<cmd> <sub>[:<state>]".
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_GH_DIR;
const argv = process.argv.slice(2);
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch { stdin = ""; }
fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ argv, stdin }) + "\\n");
const state = argv.includes("--state") ? ":" + argv[argv.indexOf("--state") + 1] : "";
const answers = JSON.parse(fs.readFileSync(path.join(dir, "answers.json"), "utf8"));
const key = argv.slice(0, 2).join(" ") + state;
if (key in answers && answers[key] !== null) { process.stdout.write(JSON.stringify(answers[key])); process.exit(0); }
if (answers[key] === null) { process.stderr.write("boom token ghp_" + "a".repeat(36)); process.exit(1); }
process.stdout.write("");
`;

interface Call { argv: string[]; stdin: string }

function harness(answers: Record<string, unknown>) {
  const dir = tempDir();
  const bin = join(dir, "gh.cjs");
  writeFileSync(bin, FAKE_GH);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  const env = { ...process.env, ALIBI_GH_BIN: bin, FAKE_GH_DIR: dir };
  const calls = (): Call[] => {
    try {
      return readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Call);
    } catch {
      return [];
    }
  };
  return { dir, bin, env, github: createGitHub(env), calls };
}

const merged = (number: number, extra: Record<string, unknown>) => ({
  number,
  title: `PR ${number}`,
  body: "",
  mergedAt: "2026-01-01T00:00:00Z",
  headRefName: `feature/${number}`,
  headRefOid: `head${number}`,
  mergeCommit: { oid: `merge${number}` },
  ...extra,
});

describe("issueNumber", () => {
  it("reads Closes and Fixes in any case and ignores other text", () => {
    expect(issueNumber("This Closes #12.")).toBe(12);
    expect(issueNumber("fixes #3")).toBe(3);
    expect(issueNumber("Relates to #5")).toBeNull();
    expect(issueNumber("")).toBeNull();
  });
});

describe("mergedPrs", () => {
  it("asks for 200, drops alibi branches, sorts oldest first and reads the linked issue", async () => {
    const h = harness({
      "pr list:merged": [
        merged(7, { mergedAt: "2026-03-01T00:00:00Z", body: "Closes #4" }),
        merged(5, { mergedAt: "2026-01-01T00:00:00Z" }),
        merged(6, { mergedAt: "2026-02-01T00:00:00Z", headRefName: "alibi/fix-pr-5" }),
      ],
    });
    const prs = await h.github.mergedPrs("acme/shop");
    expect(prs.map((pr) => pr.number)).toEqual([5, 7]);
    expect(prs[1]).toEqual({ number: 7, title: "PR 7", body: "Closes #4", mergedAt: "2026-03-01T00:00:00Z", headSha: "head7", mergeSha: "merge7", issue: 4 });
    const argv = h.calls()[0]?.argv ?? [];
    expect(argv).toEqual(expect.arrayContaining(["--repo", "acme/shop", "--base", "main", "--limit", "200"]));
  });

  it("fails clearly when gh fails, without leaking a token", async () => {
    const h = harness({ "pr list:merged": null });
    const failure = await h.github.mergedPrs("acme/shop").then(
      () => new Error("expected the call to fail"),
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
    expect(failure.message).toMatch(/gh pr list failed \(1\)/);
    expect(failure.message).not.toContain("ghp_");
  });

  it("fails when gh answers with something that is not a list", async () => {
    const h = harness({ "pr list:merged": { nope: true } });
    await expect(h.github.mergedPrs("acme/shop")).rejects.toThrow(/did not answer with a list/);
  });
});

describe("issue, findOpenPr and the draft pull request calls", () => {
  it("reads an issue's title and body", async () => {
    const h = harness({ "issue view": { title: "Limit carts", body: "Max 5 lines" } });
    expect(await h.github.issue("acme/shop", 9)).toEqual({ title: "Limit carts", body: "Max 5 lines" });
    expect(h.calls()[0]?.argv.slice(0, 3)).toEqual(["issue", "view", "9"]);
  });

  it("answers null when no pull request is open for the branch", async () => {
    const h = harness({ "pr list:open": [] });
    expect(await h.github.findOpenPr("acme/shop", "alibi/fix-pr-1")).toBeNull();
    expect(h.calls()[0]?.argv).toEqual(expect.arrayContaining(["--head", "alibi/fix-pr-1", "--limit", "200"]));
  });

  it("creates a draft with the body on stdin, then finds it", async () => {
    const h = harness({ "pr list:open": [{ number: 11, url: "https://example.test/pull/11", isDraft: true, headRefOid: "abc" }] });
    const created = await h.github.createDraftPr("acme/shop", { branch: "alibi/fix-pr-1", title: "Fix", body: "Because" });
    expect(created).toEqual({ number: 11, url: "https://example.test/pull/11", isDraft: true, headSha: "abc" });
    const create = h.calls().find((call) => call.argv[1] === "create");
    expect(create?.argv).toEqual(expect.arrayContaining(["--draft", "--head", "alibi/fix-pr-1", "--title", "Fix", "--body-file", "-"]));
    expect(create?.stdin).toBe("Because");
  });

  it("fails when a created draft cannot be found afterwards", async () => {
    const h = harness({ "pr list:open": [] });
    await expect(h.github.createDraftPr("acme/shop", { branch: "alibi/x", title: "t", body: "b" })).rejects.toThrow(/could not find it/);
  });

  it("marks ready and updates the body through gh", async () => {
    const h = harness({});
    await h.github.markReady("acme/shop", 11);
    await h.github.updateBody("acme/shop", 11, "New body");
    const [ready, edit] = h.calls();
    expect(ready?.argv).toEqual(["pr", "ready", "11", "--repo", "acme/shop"]);
    expect(edit?.argv.slice(0, 3)).toEqual(["pr", "edit", "11"]);
    expect(edit?.stdin).toBe("New body");
  });
});

describe("push", () => {
  const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const sh = (cwd: string, args: string[]): string => execFileSync("git", args, { cwd, env: { ...process.env, ...identity }, encoding: "utf8" }).trim();

  function repos() {
    const root = tempDir();
    const remote = join(root, "remote.git");
    const work = join(root, "work");
    mkdirSync(work);
    sh(root, ["init", "-q", "--bare", remote]);
    sh(work, ["init", "-q", "-b", "main"]);
    writeFileSync(join(work, "a.txt"), "1");
    sh(work, ["add", "."]);
    sh(work, ["commit", "-q", "-m", "one"]);
    return { remote, work };
  }

  it("refuses a branch that does not start with alibi/ and does not call git or gh", async () => {
    const h = harness({});
    const { remote, work } = repos();
    await expect(h.github.push(work, remote, "main")).rejects.toThrow(/only alibi\/\* branches/);
    await expect(h.github.push(work, remote, "feature/alibi/x")).rejects.toThrow(/refusing to push/);
    expect(sh(remote, ["branch", "--list"])).toBe("");
    expect(h.calls()).toEqual([]);
  });

  it("pushes a new branch, skips a push that changes nothing and force-pushes a rewritten branch", async () => {
    const h = harness({});
    const { remote, work } = repos();
    await h.github.push(work, remote, "alibi/fix-pr-1");
    expect(sh(remote, ["rev-parse", "refs/heads/alibi/fix-pr-1"])).toBe(sh(work, ["rev-parse", "HEAD"]));
    await h.github.push(work, remote, "alibi/fix-pr-1");
    sh(work, ["commit", "-q", "--amend", "-m", "rewritten"]);
    await h.github.push(work, remote, "alibi/fix-pr-1");
    expect(sh(remote, ["rev-parse", "refs/heads/alibi/fix-pr-1"])).toBe(sh(work, ["rev-parse", "HEAD"]));
  });
});
