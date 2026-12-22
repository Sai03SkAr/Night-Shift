import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NightContext } from "../src/context.ts";
import { run } from "../src/lib/exec.ts";
import { sha256 } from "../src/lib/files.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { MAX_PLANTED, addedLines, checkMeaning, maskSource, pickEvenly, plantableSites } from "../src/roles/meaning.ts";
import type { BlindSuite, CaseFile, TestOutcome, TestStatus, WitnessReport } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const NODE_MODULES = join(import.meta.dirname, "..", "node_modules");
const PACKAGE = JSON.stringify({ name: "shop", private: true, type: "module" });
const HEADER = 'import { expect, it } from "vitest";\nimport { allow } from "../../src/app.ts";\n';

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function put(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

// A real clone with a parent commit and a merge commit on top of it.
async function shop(before: Record<string, string>, after: Record<string, string>) {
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
    return (await git(seed, "rev-parse", "HEAD")).trim();
  };
  const parentSha = await commit({ "package.json": PACKAGE, ...before });
  const mergeSha = await commit(after);
  const paths = buildPaths("run1", { ALIBI_HOME: join(root, "home") }, join(root, "repo"));
  await git(root, "clone", "-q", origin, paths.target);
  symlinkSync(NODE_MODULES, join(paths.target, "node_modules"));
  const log = new Log({ file: paths.logJsonl, quiet: true });
  const ctx = { paths, log, env: {}, target: { repo: origin, dir: paths.target, sonarKey: "shop" } } as unknown as NightContext;
  const diff = await git(paths.target, "diff", "--no-color", parentSha, mergeSha);
  const file: CaseFile = { pr: 1, title: "t", mergedAt: "t", headSha: "h", mergeSha, parentSha, issue: null, caseId: "pr-1", pass: 0, promise: "", claim: "", diff, changedFiles: [], apiDoc: "", securityDoc: "" };
  const treeLeft = (): boolean => existsSync(join(paths.trees, "pr-1-meaning"));
  return { ctx, file, paths, treeLeft, logText: () => readFileSync(paths.logJsonl, "utf8") };
}

function suite(code: string): BlindSuite {
  return { role: "prosecutor", file: "alibi-prosecutor.test.ts", sha256: sha256(code), code, deniedAttempts: 0, leak: null };
}

function outcome(name: string, parent: TestStatus, merge: TestStatus, main: TestStatus = merge): TestOutcome {
  return { role: "prosecutor", name, parent, merge, main, message: "" };
}

const report = (...outcomes: TestOutcome[]): WitnessReport => ({ outcomes, error: null });

describe("addedLines", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1,3 +1,4 @@",
    " keep", "-old", "+new one", "+new two", " tail",
    "@@ -10,2 +11,2 @@", " same", "+later",
    "diff --git a/old.ts b/gone.ts", "--- a/old.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-removed",
    "diff --git a/n.ts b/n.ts", "--- /dev/null", "+++ b/n.ts", "@@ -0,0 +1 @@", "+++ looks like a header",
  ].join("\n");

  it("gives each added line its file and its line number in the new file", () => {
    expect(addedLines(diff)).toEqual([
      { file: "src/a.ts", line: 2, text: "new one" },
      { file: "src/a.ts", line: 3, text: "new two" },
      { file: "src/a.ts", line: 12, text: "later" },
      { file: "n.ts", line: 1, text: "++ looks like a header" },
    ]);
  });
});

describe("maskSource", () => {
  it("blanks strings, templates, comments and regular expressions but keeps every position", () => {
    const source = 'const a = "x < y"; // true && false\nconst b = `1 + ${a}` + /<=/.source; /* > */ const c = 1 < 2;';
    const masked = maskSource(source);
    expect(masked).toHaveLength(source.length);
    expect(masked.split("\n")[0]?.trimEnd()).toBe("const a =        ;");
    expect(masked).not.toMatch(/true|false|<=/);
    expect(masked.split("\n")[1]).toContain("const c = 1 < 2;");
  });

  it("does not take a division sign for a regular expression", () => {
    expect(maskSource("const r = a / b / c;")).toBe("const r = a / b / c;");
  });
});

describe("plantableSites", () => {
  const kinds = (line: string): string[] => plantableSites(maskSource(line)).map((site) => site.kind);

  it("finds each kind of one-token slip on a line", () => {
    const sites = plantableSites("if (!ready && n <= 5 || flag === true) return a + b;");
    const byKind = Object.fromEntries(sites.map((site) => [site.kind, site.replacement]));
    expect(byKind).toMatchObject({ "dropped not": "", "comparison boundary": "<", "number plus one": "6", "true and false": "false", "plus and minus": "-" });
    expect(sites.filter((site) => site.kind === "and and or").map((site) => site.replacement).sort()).toEqual(["&&", "||"]);
  });

  it("never plants in strings, comments or imports, and leaves !== and != alone", () => {
    expect(kinds('const message = "a < b && true"; // 1 + 2')).toEqual([]);
    expect(kinds('import { a } from "./a-1.ts";')).toEqual([]);
    expect(kinds("export type Limit = 5 | 6;")).toEqual([]);
    expect(kinds("if (a !== b && c != d) {}")).toEqual(["and and or"]);
  });

  it("leaves numbers inside names, decimals and long literals alone", () => {
    expect(kinds("const v2 = items.at(0) ?? x1 + 0.5 + 1234567890;")).toEqual(["number plus one", "plus and minus", "plus and minus"]);
  });
});

describe("pickEvenly", () => {
  it("keeps everything up to the limit and spreads the choice evenly above it", () => {
    expect(pickEvenly([1, 2, 3], 6)).toEqual([1, 2, 3]);
    expect(pickEvenly([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 6)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(pickEvenly(Array.from({ length: 20 }, (_, index) => index), MAX_PLANTED)).toHaveLength(MAX_PLANTED);
  });
});

describe("checkMeaning", () => {
  it("is meaningful when a kept test fails on the parent and catches every planted bug in a new route", async () => {
    const s = await shop(
      { "src/app.ts": "export const home = 1;\n" },
      { "src/app.ts": 'export { allow } from "./limit.ts";\n', "src/limit.ts": "export function allow(n: number): boolean {\n  return n <= 5 && n >= 1;\n}\n" },
    );
    const code = `${HEADER}it("allows five", () => { expect(allow(5)).toBe(true); });\nit("refuses six", () => { expect(allow(6)).toBe(false); });\nit("allows one", () => { expect(allow(1)).toBe(true); });\nit("refuses zero", () => { expect(allow(0)).toBe(false); });\n`;
    const names = ["allows five", "refuses six", "allows one", "refuses zero"];
    const result = await checkMeaning(s.ctx, s.file, [suite(code)], report(...names.map((name) => outcome(name, "fail", "pass"))));
    expect(result).toMatchObject({ failsOnParent: 4, planted: 5, caught: 5, meaningful: true });
    expect(result.reason).toContain("5 of 5 planted bugs were caught");
    expect(s.treeLeft()).toBe(false);
  }, 30_000);

  it("is not meaningful when tests that fail before the change cannot tell a planted bug from the real code", async () => {
    const s = await shop(
      { "src/app.ts": "export const allow = (n: number): boolean => n <= 0;\n" },
      { "src/app.ts": "export const allow = (n: number): boolean => n <= 5;\n" },
    );
    const code = `${HEADER}it("allows one", () => { expect(allow(1)).toBe(true); });\nit("refuses a hundred", () => { expect(allow(100)).toBe(false); });\n`;
    const result = await checkMeaning(s.ctx, s.file, [suite(code)], report(outcome("allows one", "fail", "pass"), outcome("refuses a hundred", "pass", "pass")));
    expect(result).toMatchObject({ failsOnParent: 1, planted: 2, caught: 0, meaningful: false });
    expect(result.reason).toMatch(/none of the 2 planted bugs was caught/);
    expect(s.treeLeft()).toBe(false);
  }, 30_000);

  it("skips a planted bug that stops the code loading and does not count it", async () => {
    const s = await shop(
      { "src/app.ts": 'export const pad = "xy";\n' },
      { "src/app.ts": 'export const pad = "ab".repeat(1 + 2 - 3);\n' },
    );
    const code = 'import { expect, it } from "vitest";\nimport { pad } from "../../src/app.ts";\nit("pads with nothing", () => { expect(pad).toBe(""); });\n';
    const result = await checkMeaning(s.ctx, s.file, [suite(code)], report(outcome("pads with nothing", "fail", "pass")));
    expect(result).toMatchObject({ failsOnParent: 1, planted: 3, caught: 3, meaningful: true });
    expect(s.logText().match(/skipped a planted bug/g)).toHaveLength(2);
  }, 30_000);

  it("judges each planted bug on its own, so one that is caught does not make the next one look caught", async () => {
    const s = await shop(
      { "src/app.ts": "export const allow = (n: number): boolean => n <= 0;\n" },
      { "src/app.ts": "export const allow = (n: number): boolean => n <= 5;\n" },
    );
    const code = `${HEADER}it("allows five", () => { expect(allow(5)).toBe(true); });\n`;
    const result = await checkMeaning(s.ctx, s.file, [suite(code)], report(outcome("allows five", "fail", "pass")));
    expect(result).toMatchObject({ planted: 2, caught: 1, meaningful: true });
    expect(result.reason).toContain("1 of 2 planted bugs were caught");
  }, 30_000);

  it("is not meaningful, and starts no tree, when no kept prosecutor test fails on the parent", async () => {
    const s = await shop({ "src/app.ts": "export const allow = (n: number): boolean => n <= 5;\n" }, { "README.md": "docs\n" });
    const result = await checkMeaning(
      s.ctx,
      s.file,
      [suite(`${HEADER}it("allows five", () => { expect(allow(5)).toBe(true); });\n`)],
      report(outcome("allows five", "pass", "pass"), outcome("flaky one", "fail", "flaky"), { ...outcome("intruder one", "fail", "pass"), role: "intruder" }),
    );
    expect(result).toMatchObject({ failsOnParent: 0, planted: 0, caught: 0, meaningful: false });
    expect(result.reason).toMatch(/no kept prosecutor test fails on the parent/);
    expect(s.treeLeft()).toBe(false);
  });

  it("stays meaningful when a test fails on the parent but nothing in src/ can be planted", async () => {
    const s = await shop({ "src/app.ts": "export const home = 1;\n", "docs.md": "a" }, { "docs.md": "b true\n" });
    const code = 'import { expect, it } from "vitest";\nit("is fine", () => { expect(1).toBe(1); });\n';
    const result = await checkMeaning(s.ctx, s.file, [suite(code)], report(outcome("is fine", "fail", "pass")));
    expect(result).toMatchObject({ planted: 0, caught: 0, meaningful: true });
    expect(result.reason).toMatch(/no one-token bug could be planted/);
  }, 30_000);
});
