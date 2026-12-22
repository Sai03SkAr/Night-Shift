import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { MARKER_FILE, credentialArgs, freshTree, git, prepareTarget, readMarker, remoteUrl, removeTree, sonarKeyOf } from "../src/lib/target.ts";
import { tempDir } from "./helpers.ts";

const IDENTITY = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function sh(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, env: { ...process.env, ...IDENTITY }, encoding: "utf8" }).trim();
}

function makeOrigin(root: string): string {
  const origin = join(root, "origin");
  mkdirSync(join(origin, "src"), { recursive: true });
  sh(origin, ["init", "-q", "-b", "main"]);
  writeFileSync(join(origin, "src", "a.ts"), "export const a = 1;\n");
  sh(origin, ["add", "."]);
  sh(origin, ["commit", "-q", "-m", "first"]);
  return origin;
}

function setup() {
  const root = tempDir();
  const origin = makeOrigin(root);
  const paths = buildPaths("run1", { ALIBI_HOME: join(root, "home") }, join(root, "repo"));
  const log = new Log({ file: paths.logJsonl, quiet: true });
  return { root, origin, paths, log };
}

describe("remoteUrl and sonarKeyOf", () => {
  it("turns owner/repo into a GitHub address and leaves paths and URLs alone", () => {
    expect(remoteUrl("acme/shop")).toBe("https://github.com/acme/shop.git");
    expect(remoteUrl("/tmp/shop")).toBe("/tmp/shop");
    expect(remoteUrl("https://example.com/x.git")).toBe("https://example.com/x.git");
  });

  it("builds the SonarQube key from the repository name", () => {
    expect(sonarKeyOf("acme/shop")).toBe("acme_shop");
    expect(sonarKeyOf("/tmp/work/shop.git")).toBe("shop");
  });

  it("clears every earlier credential helper before naming gh", () => {
    expect(credentialArgs("gh")).toEqual(["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"]);
    expect(credentialArgs("/my dir/gh")[3]).toBe("credential.helper=!'/my dir/gh' auth git-credential");
  });
});

describe("git", () => {
  it("throws with the command when git fails", async () => {
    const dir = tempDir();
    await expect(git(dir, ["rev-parse", "HEAD"])).rejects.toThrow(/git rev-parse HEAD failed/);
  });
});

describe("prepareTarget", () => {
  it("clones, plants an untracked marker and fetches again on the second call", async () => {
    const { origin, paths, log } = setup();
    const target = await prepareTarget(origin, paths, log);
    expect(target).toEqual({ repo: origin, dir: paths.target, sonarKey: "origin" });
    const marker = readMarker(target);
    expect(marker).toMatch(/^\/\/ alibi-marker-[0-9a-f]{24}$/);
    expect(sh(target.dir, ["status", "--porcelain"])).toBe("");
    writeFileSync(join(origin, "src", "b.ts"), "export const b = 2;\n");
    sh(origin, ["add", "."]);
    sh(origin, ["commit", "-q", "-m", "second"]);
    const again = await prepareTarget(origin, paths, log);
    expect(readMarker(again)).toBe(marker);
    expect(sh(again.dir, ["rev-parse", "origin/main"])).toBe(sh(origin, ["rev-parse", "HEAD"]));
  });

  it("reports a failed clone", async () => {
    const { root, paths, log } = setup();
    await expect(prepareTarget(join(root, "missing"), paths, log)).rejects.toThrow(/git clone failed/);
  });
});

describe("freshTree and removeTree", () => {
  it("adds a detached worktree with node_modules and the same marker, and replaces it on a second call", async () => {
    const { origin, paths, log } = setup();
    const target = await prepareTarget(origin, paths, log);
    mkdirSync(join(target.dir, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(target.dir, "node_modules", "pkg", "index.js"), "ok");
    const first = await freshTree(target, paths, "pr-1-merge", "origin/main");
    expect(readFileSync(join(first, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(existsSync(join(first, "node_modules", "pkg", "index.js"))).toBe(true);
    expect(readFileSync(join(first, MARKER_FILE), "utf8").trim()).toBe(readMarker(target));
    expect(sh(first, ["status", "--porcelain", "--", "src"])).toBe("");
    writeFileSync(join(first, "scratch.txt"), "left over");
    const second = await freshTree(target, paths, "pr-1-merge", "origin/main");
    expect(second).toBe(first);
    expect(existsSync(join(second, "scratch.txt"))).toBe(false);
  });

  it("creates the named branch for a fix tree and deletes an alibi branch when the tree goes", async () => {
    const { origin, paths, log } = setup();
    const target = await prepareTarget(origin, paths, log);
    const dir = await freshTree(target, paths, "pr-2-fix", "origin/main", "alibi/fix-pr-2");
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("alibi/fix-pr-2");
    await removeTree(target, paths, "pr-2-fix");
    expect(existsSync(dir)).toBe(false);
    expect(sh(target.dir, ["branch", "--list", "alibi/fix-pr-2"])).toBe("");
  });

  it("removing a tree that was never made is not an error", async () => {
    const { origin, paths, log } = setup();
    const target = await prepareTarget(origin, paths, log);
    await expect(removeTree(target, paths, "nothing")).resolves.toBeUndefined();
  });
});
