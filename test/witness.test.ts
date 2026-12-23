import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NightContext } from "../src/context.ts";
import { run } from "../src/lib/exec.ts";
import { sha256 } from "../src/lib/files.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { MESSAGE_LIMIT, SuiteLoadError, cleanMessage, runSuites, runWitness, scrub, usableSuites } from "../src/roles/witness.ts";
import type { BlindRole, BlindSuite, CaseFile } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const NODE_MODULES = join(import.meta.dirname, "..", "node_modules");

const app = (greeting: string): string => `export function createApp() {\n  return { greet: (name: string) => \`${greeting}, \${name}\` };\n}\n`;
const PACKAGE = JSON.stringify({ name: "shop", private: true, type: "module" });

const suite = (role: BlindRole, code: string, extra: Partial<BlindSuite> = {}): BlindSuite => ({ role, file: `alibi-${role}.test.ts`, sha256: sha256(code), code, deniedAttempts: 0, leak: null, ...extra });

const HEADER = 'import { expect, it } from "vitest";\nimport { createApp } from "../../src/app.ts";\n';
const HELLO = `${HEADER}it("greets with hello", () => { expect(createApp().greet("Ann")).toBe("hello, Ann"); });\n`;
const COMMA = `${HEADER}it("puts a comma after the greeting", () => { expect(createApp().greet("Bo")).toContain(", Bo"); });\n`;

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function put(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

// A real origin, a seed checkout that pushes to it, and the clone the engine would use as its target.
async function shop(first: Record<string, string>) {
  const root = tempDir();
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  await git(root, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(seed);
  await git(seed, "init", "-q", "-b", "main");
  await git(seed, "remote", "add", "origin", origin);
  const commit = async (files: Record<string, string>): Promise<string> => {
    put(seed, files);
    await git(seed, "add", "-A");
    await git(seed, "commit", "-q", "-m", "change");
    await git(seed, "push", "-q", "origin", "main");
    return git(seed, "rev-parse", "HEAD");
  };
  const parent = await commit({ "package.json": PACKAGE, ...first });
  const paths = buildPaths("run1", { ALIBI_HOME: join(root, "home") }, join(root, "repo"));
  await git(root, "clone", "-q", origin, paths.target);
  symlinkSync(NODE_MODULES, join(paths.target, "node_modules"));
  const log = new Log({ file: paths.logJsonl, quiet: true });
  const ctx = { paths, log, env: {}, target: { repo: origin, dir: paths.target, sonarKey: "shop" } } as unknown as NightContext;
  return { root, paths, ctx, parent, commit, logText: () => readFileSync(paths.logJsonl, "utf8") };
}

function caseFile(parentSha: string, mergeSha: string): CaseFile {
  return { pr: 1, title: "t", mergedAt: "t", headSha: "h", mergeSha, parentSha, issue: null, caseId: "pr-1", pass: 0, promise: "", claim: "", diff: "", changedFiles: [], apiDoc: "", securityDoc: "" };
}

const treesLeft = (paths: { trees: string }): boolean => ["parent", "merge", "main"].some((name) => existsSync(join(paths.trees, `pr-1-witness-${name}`)));

describe("cleanMessage", () => {
  it("removes the tree path, other machine paths, colour codes and tokens, and cuts to the limit", () => {
    const tree = tempDir();
    const raw = `\u001b[31mFAIL\u001b[0m at ${tree}/src/app.ts:3 and /Users/someone/work/x.ts, ~/secret/y and /var/folders/ab/c.ts token ghp_${"a".repeat(36)}`;
    const cleaned = cleanMessage(raw, tree);
    expect(cleaned).toBe("FAIL at /src/app.ts:3 and <path>, <path> and <path> token [redacted]");
    expect(cleanMessage("x".repeat(5000), tree)).toHaveLength(MESSAGE_LIMIT);
  });
});

describe("scrub", () => {
  it("keeps paths inside a tree under home readable, also once home was written as ~, and does not cut", () => {
    const tree = join(homedir(), ".alibi", "run1", "trees", "pr-1-fix");
    expect(scrub(`not ok at ${tree}/tests/price.test.ts:4 and ~/.alibi/run1/trees/pr-1-fix/src/app.ts`, tree)).toBe("not ok at /tests/price.test.ts:4 and /src/app.ts");
    expect(scrub("x".repeat(5000), tree)).toHaveLength(5000);
  });
});

describe("usableSuites", () => {
  it("drops suites that leaked or are empty", () => {
    const good = suite("prosecutor", HELLO);
    expect(usableSuites([good, suite("intruder", HELLO, { leak: "read outside" }), suite("intruder", "")])).toEqual([good]);
  });
});

describe("runSuites", () => {
  it("reports a pass, a failure with a short message without paths, and removes its files", async () => {
    const s = await shop({ "src/app.ts": app("hello") });
    const code = `${HELLO}it("greets with goodbye", () => { expect(createApp().greet("Ann")).toBe("goodbye, Ann"); });\n`;
    const results = await runSuites(s.paths.target, [suite("prosecutor", code)], 1);
    expect(results.get("prosecutor::greets with hello")).toEqual({ status: "pass", message: "" });
    const failed = results.get("prosecutor::greets with goodbye");
    expect(failed?.status).toBe("fail");
    expect(failed?.message).toContain("goodbye, Ann");
    expect(failed?.message).not.toContain(s.paths.target);
    expect(failed?.message.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    expect(existsSync(join(s.paths.target, "tests", "blind"))).toBe(false);
  });

  it("keeps a tests/blind folder that was already there, with its own files", async () => {
    const s = await shop({ "src/app.ts": app("hello"), "tests/blind/own.test.ts": HELLO });
    await runSuites(s.paths.target, [suite("intruder", COMMA)], 1);
    expect(existsSync(join(s.paths.target, "tests", "blind", "own.test.ts"))).toBe(true);
    expect(existsSync(join(s.paths.target, "tests", "blind", "alibi-intruder.test.ts"))).toBe(false);
  });

  it("marks a test that passes in some runs and fails in others as flaky", async () => {
    const s = await shop({ "src/app.ts": app("hello") });
    const counter = join(s.root, "counter.txt");
    const code = `import { expect, it } from "vitest";\nimport { existsSync, readFileSync, writeFileSync } from "node:fs";\nit("alternates", () => {\n  const file = ${JSON.stringify(counter)};\n  const seen = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;\n  writeFileSync(file, String(seen + 1));\n  expect(seen % 2).toBe(0);\n});\n`;
    const results = await runSuites(s.paths.target, [suite("prosecutor", code)], 3);
    expect(results.get("prosecutor::alternates")?.status).toBe("flaky");
    expect(results.get("prosecutor::alternates")?.message).not.toBe("");
  });

  it("runs both roles at once and keeps their tests apart", async () => {
    const s = await shop({ "src/app.ts": app("hello") });
    const results = await runSuites(s.paths.target, [suite("prosecutor", HELLO), suite("intruder", COMMA)], 2);
    expect([...results.keys()].sort()).toEqual(["intruder::puts a comma after the greeting", "prosecutor::greets with hello"]);
    expect([...results.values()].every((result) => result.status === "pass")).toBe(true);
  });

  it("throws a load error, not a set of failures, when a suite cannot be loaded", async () => {
    const s = await shop({ "src/app.ts": app("hello") });
    const broken = `${HEADER}import { missing } from "../../src/not-there.ts";\nit("never runs", () => { expect(missing).toBe(1); });\n`;
    const error = await runSuites(s.paths.target, [suite("prosecutor", broken)], 1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SuiteLoadError);
    expect((error as Error).message).toMatch(/prosecutor suite could not be loaded/);
    expect((error as Error).message).not.toContain(s.paths.target);
    expect(existsSync(join(s.paths.target, "tests", "blind"))).toBe(false);
    const syntax = await runSuites(s.paths.target, [suite("intruder", "it('x', ( => {")], 1).catch((caught: unknown) => caught);
    expect(syntax).toBeInstanceOf(SuiteLoadError);
  });
});

describe("runWitness", () => {
  it("lines the outcomes up across parent, merge and main, and counts a suite that cannot load on the parent as failing there", async () => {
    const s = await shop({ "src/app.ts": app("hi") });
    const merge = await s.commit({ "src/app.ts": 'export { createApp } from "./greeter.ts";\n', "src/greeter.ts": `${app("howdy")}export const greet = 1;\n` });
    await s.commit({ "src/greeter.ts": `${app("hello")}export const greet = 1;\n` });
    const greeter = `import { expect, it } from "vitest";\nimport { greet } from "../../src/greeter.ts";\nit("has a greeter", () => { expect(greet).toBe(1); });\n`;
    const report = await runWitness(s.ctx, caseFile(s.parent, merge), [suite("prosecutor", HELLO), suite("intruder", greeter)]);
    expect(report.error).toBeNull();
    const byName = Object.fromEntries(report.outcomes.map((outcome) => [`${outcome.role}::${outcome.name}`, outcome]));
    expect(Object.keys(byName).sort()).toEqual(["intruder::has a greeter", "prosecutor::greets with hello"]);
    expect(byName["prosecutor::greets with hello"]).toMatchObject({ parent: "fail", merge: "fail", main: "pass" });
    expect(byName["prosecutor::greets with hello"]?.message).toContain("howdy, Ann");
    expect(byName["intruder::has a greeter"]).toMatchObject({ parent: "fail", merge: "pass", main: "pass" });
    expect(byName["intruder::has a greeter"]?.message).toMatch(/intruder suite could not be loaded/);
    expect(s.logText()).toContain("cannot load on the parent commit");
    expect(treesLeft(s.paths)).toBe(false);
  });

  it("reports an error, not failures, when a suite cannot load on the merge commit", async () => {
    const s = await shop({ "src/app.ts": app("hi") });
    const merge = await s.commit({ "src/app.ts": app("hello") });
    const code = `import { it } from "vitest";\nimport "../../src/not-there.ts";\nit("x", () => {});\n`;
    const report = await runWitness(s.ctx, caseFile(s.parent, merge), [suite("prosecutor", code)]);
    expect(report.outcomes).toEqual([]);
    expect(report.error).toMatch(/could not be loaded/);
    expect(treesLeft(s.paths)).toBe(false);
  });

  it("reports an error when the merge commit does not exist", async () => {
    const s = await shop({ "src/app.ts": app("hi") });
    const report = await runWitness(s.ctx, caseFile(s.parent, "0".repeat(40)), [suite("prosecutor", HELLO)]);
    expect(report.outcomes).toEqual([]);
    expect(report.error).toMatch(/git worktree add/);
  });

  it("does not run anything when no suite is usable", async () => {
    const s = await shop({ "src/app.ts": app("hi") });
    const report = await runWitness(s.ctx, caseFile(s.parent, s.parent), [suite("prosecutor", HELLO, { leak: "outside" })]);
    expect(report).toEqual({ outcomes: [], error: "there is no usable blind suite to run" });
  });
});
