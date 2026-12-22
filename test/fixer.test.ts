import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newBoard } from "../src/case/board.ts";
import type { Board } from "../src/case/board.ts";
import { fixerStep, realRoles } from "../src/case/steps.ts";
import type { StepEnv } from "../src/case/steps.ts";
import type { NightContext } from "../src/context.ts";
import type { GitHub, OpenPr } from "../src/lib/github.ts";
import { run } from "../src/lib/exec.ts";
import { sha256 } from "../src/lib/files.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import type { TirionJob, TirionResult } from "../src/lib/tirion.ts";
import { blindTestPath, changedPaths, dropTests, fixBranch, lockedContents, lockedTests, runFixer } from "../src/roles/fixer.ts";
import type { BlindSuite, CaseFile, GateIssue, TestOutcome } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const PRICE_BEFORE = "export function price(amount: number, coupon?: string): number {\n  return coupon === undefined ? amount : amount;\n}\n";
const PRICE_FIXED = "export function price(amount: number, coupon?: string): number {\n  return coupon === \"SAVE10\" ? amount * 0.9 : amount;\n}\n";

const SUITE_CODE = `import assert from "node:assert/strict";
import { it } from "node:test";
import { price } from "../../src/price.ts";

it("takes ten percent off with SAVE10", () => {
  assert.equal(price(100, "SAVE10"), 90);
});

it("takes five percent off with SAVE10", () => {
  assert.equal(price(100, "SAVE10"), 95);
});

it("charges the full price without a coupon", () => {
  assert.equal(price(100), 100);
});
`;

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "shop", private: true, type: "module", scripts: { typecheck: "node scripts/typecheck.mjs", test: "node --test" } }),
  "scripts/typecheck.mjs": 'import { readFileSync } from "node:fs";\nif (readFileSync("src/price.ts", "utf8").includes("TYPE_ERROR")) process.exit(1);\n',
  "src/price.ts": PRICE_BEFORE,
  "tests/price.test.ts": 'import assert from "node:assert/strict";\nimport { it } from "node:test";\nimport { price } from "../src/price.ts";\nit("keeps the plain price", () => { assert.equal(price(7), 7); });\n',
};

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
}

type Edit = (cwd: string) => void;

async function fixture(files: Record<string, string> = {}) {
  const root = tempDir();
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  await git(root, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(seed);
  await git(seed, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries({ ...FILES, ...files })) write(seed, path, text);
  await git(seed, "add", "-A");
  await git(seed, "commit", "-q", "-m", "shop");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "-q", "origin", "main");
  const env = { ...process.env, ALIBI_HOME: join(root, "home") };
  const paths = buildPaths("run1", env, join(root, "alibi"));
  await git(root, "clone", "-q", origin, paths.target);
  write(paths.target, "src/alibi-marker.txt", "// alibi-marker-test\n");
  const log = new Log({ file: paths.logJsonl, quiet: true });

  const jobs: TirionJob[] = [];
  const briefs: string[] = [];
  let edits: Edit[] = [];
  let reply: Partial<TirionResult> = {};
  const ctx = {
    paths, log, env,
    target: { repo: origin, dir: paths.target, sonarKey: "shop" },
    tirion: (job: TirionJob) => {
      jobs.push(job);
      briefs.push(readFileSync(job.promptFile, "utf8"));
      const edit = edits[Math.min(jobs.length - 1, edits.length - 1)];
      edit?.(job.cwd);
      return Promise.resolve({ status: "completed", text: "done", costUsd: 0.5, sessionId: null, transcriptFile: "t", exitCode: 0, inputTokens: 1, outputTokens: 1, ...reply } as TirionResult);
    },
  } as unknown as NightContext;
  return {
    ctx, paths, jobs, briefs, origin,
    script: (...next: Edit[]) => { edits = next; },
    answer: (next: Partial<TirionResult>) => { reply = next; },
  };
}

const FIX: Edit = (cwd) => write(cwd, "src/price.ts", PRICE_FIXED);

function file(): CaseFile {
  return {
    pr: 7, title: "Add coupons\nwith a long   title", mergedAt: "t", headSha: "h", mergeSha: "m", parentSha: "p", issue: 3, caseId: "pr-7", pass: 1,
    promise: "A coupon SAVE10 takes ten percent off the price.", claim: "", diff: "", changedFiles: ["src/price.ts"], apiDoc: "", securityDoc: "",
  };
}

const SUITE: BlindSuite = { role: "prosecutor", file: "suite.test.ts", sha256: sha256(SUITE_CODE), code: SUITE_CODE, deniedAttempts: 0, leak: null };
const TEN: TestOutcome = { role: "prosecutor", name: "takes ten percent off with SAVE10", parent: "fail", merge: "fail", main: "fail", message: "Expected 100 to equal 90" };
const FIVE: TestOutcome = { role: "prosecutor", name: "takes five percent off with SAVE10", parent: "fail", merge: "fail", main: "fail", message: "Expected 100 to equal 95" };
const DROPPED = ["takes five percent off with SAVE10"];

async function headOf(dir: string, ref: string): Promise<string> {
  return git(dir, "rev-parse", ref);
}

describe("runFixer", () => {
  it("writes the locked tests, runs Tirion in build mode, checks, and commits as the Alibi author", async () => {
    const f = await fixture();
    f.script(FIX);
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result).toMatchObject({ ok: true, branch: "alibi/fix-pr-7", costUsd: 0.5 });
    expect(result.sha).toMatch(/^[0-9a-f]{40}$/);

    const job = f.jobs[0];
    expect(job).toMatchObject({ mode: "build", cwd: f.paths.tree("pr-7", "fix"), timeoutSeconds: 900 });
    expect(job?.allowTools).toContain("shell");
    expect(job?.denyTools).toEqual(expect.arrayContaining(["webfetch", "websearch"]));

    const target = f.paths.target;
    expect(await headOf(target, "refs/heads/alibi/fix-pr-7")).toBe(result.sha);
    expect(await git(target, "log", "-1", "--format=%an <%ae>", result.sha)).toBe("Sai03SkAr <180021334+Sai03SkAr@users.noreply.github.com>");
    const message = await git(target, "log", "-1", "--format=%B", result.sha);
    expect(message).toContain("PR #7");
    expect(message).toContain("Fix written by Tirion for Alibi");
    expect(await git(target, "show", `${result.sha}:src/price.ts`)).toBe(PRICE_FIXED.trim());
    expect(await git(target, "diff", "--name-only", "origin/main", result.sha)).toBe("src/price.ts\ntests/blind/pr-7.prosecutor.test.ts");
    expect(await headOf(target, "origin/main")).toBe(await headOf(target, `${result.sha}~1`));
  });

  it("commits the copy without the dropped test, and the hash that was locked is that copy's", async () => {
    const f = await fixture();
    f.script(FIX);
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    const committed = await git(f.paths.target, "show", `${result.sha}:${blindTestPath(7, "prosecutor")}`);
    expect(committed).not.toContain("five percent");
    expect(committed).toContain("ten percent");
    expect(committed).toContain("without a coupon");
    const locked = await lockedTests(file(), [SUITE], [TEN], DROPPED);
    expect(Object.keys(locked)).toEqual(["tests/blind/pr-7.prosecutor.test.ts"]);
    expect(sha256(readFileSync(join(f.paths.tree("pr-7", "fix"), blindTestPath(7, "prosecutor")), "utf8"))).toBe(locked[blindTestPath(7, "prosecutor")]);
  });

  it("commits a suite whole when nothing was dropped, and leaves out a suite with no failing test", async () => {
    const f = await fixture();
    f.script(FIX);
    const intruder: BlindSuite = { ...SUITE, role: "intruder", code: "// no failures here\n" };
    const whole: BlindSuite = { ...SUITE, code: SUITE_CODE.replace("95", "90") };
    const result = await runFixer(f.ctx, file(), [whole, intruder], [TEN, FIVE], 1, []);
    expect(result.ok).toBe(true);
    expect(await git(f.paths.target, "ls-tree", "-r", "--name-only", result.sha, "tests/blind")).toBe("tests/blind/pr-7.prosecutor.test.ts");
    expect(await git(f.paths.target, "show", `${result.sha}:tests/blind/pr-7.prosecutor.test.ts`)).toBe(whole.code.trim());
  });

  it("puts the promise, the failing tests, the messages, the rules and the issues in the brief", async () => {
    const f = await fixture();
    f.script(FIX);
    const issues: GateIssue[] = [{ rule: "typescript:S1854", severity: "MAJOR", message: "Remove this useless assignment", file: "src/price.ts", line: 3 }];
    await runFixer(f.ctx, file(), [SUITE], [TEN], 1, issues, DROPPED);
    const brief = f.briefs[0] ?? "";
    expect(brief).toContain("A coupon SAVE10 takes ten percent off the price.");
    expect(brief).toContain("takes ten percent off with SAVE10");
    expect(brief).toContain("assert.equal(price(100, \"SAVE10\"), 90);");
    expect(brief).toContain("Expected 100 to equal 90");
    expect(brief).toContain("tests/blind/pr-7.prosecutor.test.ts");
    expect(brief).toContain("Edit only files under `src/`");
    expect(brief).toContain("special-case the values");
    expect(brief).toContain("typescript:S1854 (MAJOR) src/price.ts:3: Remove this useless assignment");
    expect(brief).not.toContain("five percent");
  });

  it("refuses a fix that touches a test file", async () => {
    const f = await fixture();
    f.script((cwd) => {
      FIX(cwd);
      appendFileSync(join(cwd, "tests/price.test.ts"), "// loosened\n");
    });
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result.ok).toBe(false);
    expect(result.sha).toBe("");
    expect(result.note).toContain("tests/price.test.ts");
    expect(await headOf(f.paths.target, "refs/heads/alibi/fix-pr-7")).toBe(await headOf(f.paths.target, "origin/main"));
  });

  it("refuses a new test file anywhere, including one under tests/blind with another name", async () => {
    const f = await fixture();
    f.script((cwd) => {
      FIX(cwd);
      write(cwd, "tests/blind/extra.test.ts", "// mine\n");
    });
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result).toMatchObject({ ok: false });
    expect(result.note).toContain("tests/blind/extra.test.ts");
  });

  it("refuses a fix that changes package.json", async () => {
    const f = await fixture();
    f.script((cwd) => {
      FIX(cwd);
      write(cwd, "package.json", JSON.stringify({ name: "shop", scripts: { typecheck: "true", test: "true" } }));
    });
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("package.json");
  });

  it("refuses a fix that edits or deletes a locked blind test", async () => {
    const f = await fixture();
    f.script((cwd) => {
      FIX(cwd);
      appendFileSync(join(cwd, blindTestPath(7, "prosecutor")), "// softened\n");
    });
    const edited = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(edited.ok).toBe(false);
    expect(edited.note).toContain("blind tests must stay");
    expect(edited.note).toContain("was changed");

    const g = await fixture();
    g.script((cwd) => {
      FIX(cwd);
      writeFileSync(join(cwd, blindTestPath(7, "prosecutor")), "");
    });
    expect((await runFixer(g.ctx, file(), [SUITE], [TEN], 1, [], DROPPED)).ok).toBe(false);
  });

  it("fails when Tirion does not finish", async () => {
    const f = await fixture();
    f.script(FIX);
    f.answer({ status: "timeout", text: "ran out of time", costUsd: 0.25 });
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result).toMatchObject({ ok: false, costUsd: 0.25 });
    expect(result.note).toContain("timeout");
  });

  it("fails when nothing was changed", async () => {
    const f = await fixture();
    f.script(() => undefined);
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("test suite failed");
  });

  it("fails on a type error, and a second round reuses the tree and is told why", async () => {
    const f = await fixture();
    f.script(
      (cwd) => write(cwd, "src/price.ts", `${PRICE_FIXED}// TYPE_ERROR\n`),
      FIX,
    );
    const first = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(first).toMatchObject({ ok: false });
    expect(first.note).toContain("typecheck failed");
    expect(existsSync(join(f.paths.tree("pr-7", "fix"), "src/price.ts"))).toBe(true);

    const second = await runFixer(f.ctx, file(), [SUITE], [TEN], 2, [], DROPPED);
    expect(second.ok).toBe(true);
    expect(f.briefs[1]).toContain("The last attempt was refused by the checks");
    expect(f.briefs[1]).toContain("typecheck failed");
    expect(f.jobs[1]?.cwd).toBe(f.jobs[0]?.cwd);
    expect(f.jobs.map((job) => job.id)).toEqual(["fix-pr-7-r1", "fix-pr-7-r2"]);
  });

  it("fails when an existing test breaks and reports the failing output", async () => {
    const f = await fixture();
    f.script((cwd) => write(cwd, "src/price.ts", "export function price(amount: number, coupon?: string): number {\n  return coupon === \"SAVE10\" ? amount * 0.9 : amount + 1;\n}\n"));
    const result = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("the test suite failed");
    expect(result.note).toContain("keeps the plain price");
  });

  it("builds on the earlier commit in a later round after the gate was red", async () => {
    const f = await fixture();
    f.script(FIX, (cwd) => appendFileSync(join(cwd, "src/price.ts"), "// tidied for SonarQube\n"));
    const first = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    const issues: GateIssue[] = [{ rule: "typescript:S100", severity: "MINOR", message: "Rename this function", file: "src/price.ts", line: null }];
    const second = await runFixer(f.ctx, file(), [SUITE], [TEN], 2, issues, DROPPED);
    expect(second.ok).toBe(true);
    expect(second.sha).not.toBe(first.sha);
    expect(await headOf(f.paths.target, `${second.sha}~1`)).toBe(first.sha);
    expect(f.briefs[1]).toContain("typescript:S100 (MINOR) src/price.ts: Rename this function");
    expect(f.briefs[1]).not.toContain("refused by the checks");
  });

  it("returns the receipt of a round it already finished, unless the branch lost that commit", async () => {
    const f = await fixture();
    f.script(FIX);
    const first = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    const again = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(again).toEqual(first);
    expect(f.jobs).toHaveLength(1);

    await git(f.paths.tree("pr-7", "fix"), "reset", "-q", "--hard", "origin/main");
    const third = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(f.jobs).toHaveLength(2);
    expect(third.ok).toBe(true);
  });

  it("keeps a failed round's receipt so a restart does not pay for it twice", async () => {
    const f = await fixture();
    f.script(() => undefined);
    await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    const again = await runFixer(f.ctx, file(), [SUITE], [TEN], 1, [], DROPPED);
    expect(again.ok).toBe(false);
    expect(f.jobs).toHaveLength(1);
  });
});

// An existing test that asks for the opposite of the locked one: no change to src/ passes both.
const OPPOSITE = {
  "tests/price.test.ts": 'import assert from "node:assert/strict";\nimport { it } from "node:test";\nimport { price } from "../src/price.ts";\nit("ignores coupons", () => { assert.equal(price(100, "SAVE10"), 100); });\n',
};

const WRONG_FIX: Edit = (cwd) => write(cwd, "src/price.ts", PRICE_FIXED.replace("0.9", "0.8"));

describe("a conflict with an existing test", () => {
  const attempt = (ctx: NightContext, round: number) => runFixer(ctx, file(), [SUITE], [TEN], round, [], DROPPED);

  it("is not committed in round 1, and is committed when found in a later round", async () => {
    const f = await fixture(OPPOSITE);
    f.script(FIX, () => undefined);
    const first = await attempt(f.ctx, 1);
    expect(first).toMatchObject({ ok: false, conflict: true, sha: "" });
    expect(first.note).toContain("ignores coupons");
    expect(await headOf(f.paths.target, "refs/heads/alibi/fix-pr-7")).toBe(await headOf(f.paths.target, "origin/main"));

    const second = await attempt(f.ctx, 2);
    expect(second).toMatchObject({ ok: false, conflict: true });
    expect(f.briefs[1]).toContain("ignores coupons");
    expect(await headOf(f.paths.target, "refs/heads/alibi/fix-pr-7")).toBe(second.sha);
    expect(await git(f.paths.target, "show", `${second.sha}:src/price.ts`)).toBe(PRICE_FIXED.trim());
  });

  it("is found when Tirion ended as failed because its own check failed", async () => {
    const f = await fixture(OPPOSITE);
    f.script(FIX);
    f.answer({ status: "failed", text: "npm test failed" });
    expect(await attempt(f.ctx, 1)).toMatchObject({ ok: false, conflict: true });
  });

  it("keeps the commit when the run died between the commit and its receipt", async () => {
    const f = await fixture(OPPOSITE);
    f.script(FIX, () => undefined);
    await attempt(f.ctx, 1);
    const second = await attempt(f.ctx, 2);
    const receipts = f.paths.receipts("pr-7");
    for (const name of readdirSync(receipts).filter((item) => item.startsWith("fixer-r2"))) rmSync(join(receipts, name));
    const again = await attempt(f.ctx, 2);
    expect(f.jobs).toHaveLength(3);
    expect(again).toMatchObject({ conflict: true, sha: second.sha });
  });

  it("runs a committed round again when the branch no longer holds the commit", async () => {
    const f = await fixture(OPPOSITE);
    f.script(FIX);
    await attempt(f.ctx, 2);
    await git(f.paths.tree("pr-7", "fix"), "reset", "-q", "--hard", "origin/main");
    await attempt(f.ctx, 2);
    expect(f.jobs).toHaveLength(2);
  });

  it("is not one when the locked tests themselves fail", async () => {
    const f = await fixture(OPPOSITE);
    f.script(WRONG_FIX);
    const result = await attempt(f.ctx, 2);
    expect(result).toMatchObject({ ok: false, conflict: false, sha: "" });
    expect(result.note).toContain("the test suite failed");
  });

  it("is not one without a change under src/, and a failed Tirion keeps its note then", async () => {
    const f = await fixture(OPPOSITE);
    f.script(() => undefined);
    expect(await attempt(f.ctx, 1)).toMatchObject({ ok: false, conflict: false });

    const g = await fixture(OPPOSITE);
    g.script(() => undefined);
    g.answer({ status: "failed", text: "gave up" });
    const result = await attempt(g.ctx, 2);
    expect(result).toMatchObject({ ok: false, conflict: false, sha: "" });
    expect(result.note).toBe("tirion did not finish the fix (failed): gave up");
  });

  it("commits a good tree although Tirion ended as failed, and reports other check failures as they are", async () => {
    const f = await fixture();
    f.script(FIX);
    f.answer({ status: "failed" });
    expect(await attempt(f.ctx, 1)).toMatchObject({ ok: true, conflict: false });

    const g = await fixture(OPPOSITE);
    g.script((cwd) => write(cwd, "src/price.ts", `${PRICE_FIXED}// TYPE_ERROR\n`));
    g.answer({ status: "failed" });
    const result = await attempt(g.ctx, 2);
    expect(result).toMatchObject({ ok: false, conflict: false });
    expect(result.note).toContain("typecheck failed");
  });
});

describe("asking a person about a conflict", () => {
  async function world() {
    const f = await fixture(OPPOSITE);
    f.script(FIX, () => undefined);
    const state = { prs: [] as OpenPr[], bodies: [] as string[], pushed: [] as string[], ready: 0, dieAfterCreate: false };
    const github = {
      push: async (dir: string) => { state.pushed.push(await headOf(dir, "HEAD")); },
      findOpenPr: () => Promise.resolve(state.prs[0] ?? null),
      createDraftPr: (_repo: string, input: { body: string }) => {
        const pr = { number: 12, url: "https://github.com/o/shop/pull/12", isDraft: true, headSha: "" };
        state.prs.push(pr);
        state.bodies.push(input.body);
        return state.dieAfterCreate ? Promise.reject(new Error("killed")) : Promise.resolve(pr);
      },
      updateBody: (_repo: string, _number: number, body: string) => { state.bodies.push(body); return Promise.resolve(); },
      markReady: () => { state.ready += 1; return Promise.resolve(); },
    } as unknown as GitHub;
    const board: Board = { ...newBoard("t"), file: file(), suites: [SUITE], confirmed: [TEN], dropped: DROPPED.map((name) => `prosecutor::${name}`), verdict: "broken", reason: "the coupon does nothing" };
    const env: StepEnv = { ctx: { ...f.ctx, github }, entry: file(), pass: 0, board, caseId: "pr-7", roles: realRoles };
    return { f, env, state };
  }

  it("opens one draft with the check output after a second conflict, and never marks it ready", async () => {
    const { env, state } = await world();
    expect(await fixerStep(env, 1)).toMatchObject({ route: "retry" });
    expect(state.prs).toHaveLength(0);
    expect(await fixerStep(env, 2)).toMatchObject({ route: "next" });
    expect(env.board.fix).toMatchObject({ state: "needs_person", rounds: 2, gate: null, prUrl: "https://github.com/o/shop/pull/12" });
    expect(env.board.fix.note).toContain("A person must decide which test is right.");
    expect(env.board.fix.note).not.toContain("\n");
    expect(state.pushed).toEqual([env.board.commit?.sha]);
    expect(state.prs).toHaveLength(1);
    expect(state.ready).toBe(0);
    const body = state.bodies.at(-1) ?? "";
    expect(body).toContain("an existing test expects the opposite");
    expect(body).toMatch(/```\n[\s\S]*ignores coupons[\s\S]*\n```/);
    expect(body).toContain("A person must decide which test is right.");
    expect(body).not.toContain(env.ctx.paths.home);
  });

  it("opens no second pull request and keeps the commit after a crash that followed the draft", async () => {
    const { f, env, state } = await world();
    await fixerStep(env, 1);
    // The checkpoint holds the board as it was after round 1.
    const saved = structuredClone(env.board);
    state.dieAfterCreate = true;
    await expect(fixerStep(env, 2)).rejects.toThrow("killed");
    state.dieAfterCreate = false;

    const resumed = { ...env, board: saved };
    expect(await fixerStep(resumed, 2)).toMatchObject({ route: "next" });
    expect(resumed.board.fix.state).toBe("needs_person");
    expect(state.prs).toHaveLength(1);
    expect(f.jobs).toHaveLength(2);
    expect(new Set(state.pushed)).toEqual(new Set([resumed.board.commit?.sha]));
    expect(await headOf(f.paths.target, "refs/heads/alibi/fix-pr-7")).toBe(resumed.board.commit?.sha);
  });
});

describe("the locked tests", () => {
  const NESTED = `import { describe, it, test } from "vitest";
describe("cart", () => {
  it("keeps this", () => {});
  describe("coupons", () => {
    test("drops this", () => {
      expect(call("it(")).toBe(1);
    });
  });
  it.skip("drops skipped too", () => {});
});
it("top level", () => {});
`;

  it("drops a top-level call, a nested call by title or by path, and an it.skip", async () => {
    expect(await dropTests(SUITE_CODE, new Set(["takes five percent off with SAVE10"]))).not.toContain("five percent");
    const nested = await dropTests(NESTED, new Set(["drops this", "cart > drops skipped too"]));
    expect(nested).not.toContain("drops this");
    expect(nested).not.toContain("drops skipped too");
    expect(nested).toContain('it("keeps this"');
    expect(nested).toContain('it("top level"');
    expect(nested).toContain('describe("coupons"');
  });

  it("leaves the code alone when no name matches or none is given", async () => {
    expect(await dropTests(NESTED, new Set(["no such test"]))).toBe(NESTED);
    expect(await dropTests(NESTED, new Set())).toBe(NESTED);
  });

  it("drops a nested test by the name the witness reports, its titles joined by spaces", async () => {
    const suite: BlindSuite = { ...SUITE, code: NESTED };
    const contents = await lockedContents(file(), [suite], [TEN], ["prosecutor::cart coupons drops this"]);
    expect(contents[blindTestPath(7, "prosecutor")]).not.toContain("drops this");
    expect(contents[blindTestPath(7, "prosecutor")]).toContain('it("keeps this"');
  });

  it("separates dropped names by role", async () => {
    const intruder: BlindSuite = { ...SUITE, role: "intruder", code: SUITE_CODE };
    const both: TestOutcome[] = [TEN, { ...TEN, role: "intruder" }];
    const contents = await lockedContents(file(), [SUITE, intruder], both, ["intruder::takes five percent off with SAVE10"]);
    expect(contents[blindTestPath(7, "prosecutor")]).toContain("five percent");
    expect(contents[blindTestPath(7, "intruder")]).not.toContain("five percent");
    const plain = await lockedContents(file(), [SUITE, intruder], both, DROPPED);
    expect(plain[blindTestPath(7, "prosecutor")]).not.toContain("five percent");
    expect(plain[blindTestPath(7, "intruder")]).not.toContain("five percent");
  });

  it("names the branch and the files", () => {
    expect(fixBranch(12)).toBe("alibi/fix-pr-12");
    expect(blindTestPath(12, "intruder")).toBe("tests/blind/pr-12.intruder.test.ts");
  });
});

describe("changedPaths", () => {
  it("reads modified, untracked, renamed and quoted entries", () => {
    const output = ' M src/a.ts\n?? tests/blind/x.test.ts\nR  old.ts -> src/new.ts\nD  src/gone.ts\n?? "src/odd name.ts"\n';
    expect(changedPaths(output)).toEqual(["src/a.ts", "tests/blind/x.test.ts", "old.ts", "src/new.ts", "src/gone.ts", "src/odd name.ts"]);
    expect(changedPaths("")).toEqual([]);
  });
});
