import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NightContext } from "../src/context.ts";
import { run } from "../src/lib/exec.ts";
import { sha256 } from "../src/lib/files.ts";
import type { GitHub, OpenPr } from "../src/lib/github.ts";
import type { Logger } from "../src/lib/log.ts";
import type { Sonar } from "../src/lib/sonar.ts";
import { openDraft, runGatekeeper } from "../src/roles/gatekeeper.ts";
import type { GateIssue } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const TEST_PATH = "tests/blind/pr-7.prosecutor.test.ts";
const TEST_CODE = 'import { it } from "vitest";\nit("totals", () => {});\n';

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function repo(code = TEST_CODE): Promise<{ dir: string; sha: string }> {
  const dir = tempDir();
  await git(dir, "init", "-q");
  mkdirSync(join(dir, "tests/blind"), { recursive: true });
  writeFileSync(join(dir, TEST_PATH), code);
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "fix");
  return { dir, sha: await git(dir, "rev-parse", "HEAD") };
}

interface Scenario {
  analysed?: (string | null)[];
  gates?: ("OK" | "ERROR" | "NONE")[];
  issues?: GateIssue[];
  existingPr?: OpenPr | null;
  crashAfterCreate?: boolean;
  crashBeforeCreate?: boolean;
}

function world(scenario: Scenario = {}) {
  let clock = Date.parse("2026-12-22T22:00:00Z");
  const sleeps: number[] = [];
  const events: string[] = [];
  const state = { pr: scenario.existingPr ?? null, created: 0, ready: 0, pushes: 0, crashAfterCreate: scenario.crashAfterCreate === true, crashBeforeCreate: scenario.crashBeforeCreate === true };
  const analysed = [...(scenario.analysed ?? [])];
  const gates = [...(scenario.gates ?? ["OK"])];
  const calls = { analysed: 0, gate: 0, issues: 0 };

  const github: GitHub = {
    mergedPrs: () => Promise.resolve([]),
    issue: () => Promise.resolve({ title: "", body: "" }),
    findOpenPr: () => Promise.resolve(state.pr),
    createDraftPr: (_repo, input) => {
      events.push(`create ${input.branch}`);
      if (state.crashBeforeCreate) {
        state.crashBeforeCreate = false;
        return Promise.reject(new Error("killed before the pull request existed"));
      }
      state.created += 1;
      state.pr = { number: 12, url: "https://github.test/shop/pull/12", isDraft: true, headSha: "x" };
      if (state.crashAfterCreate) {
        state.crashAfterCreate = false;
        return Promise.reject(new Error("killed after GitHub made the pull request"));
      }
      return Promise.resolve(state.pr);
    },
    markReady: () => {
      state.ready += 1;
      if (state.pr !== null) state.pr = { ...state.pr, isDraft: false };
      return Promise.resolve();
    },
    updateBody: (_repo, number, body) => {
      events.push(`body ${number} ${body}`);
      return Promise.resolve();
    },
    push: (_dir, _repo, branch) => {
      state.pushes += 1;
      events.push(`push ${branch}`);
      return Promise.resolve();
    },
  };
  const sonar: Sonar = {
    analysedCommit: () => {
      calls.analysed += 1;
      const next = analysed.length > 1 ? analysed.shift() : analysed[0];
      return Promise.resolve(next ?? null);
    },
    gate: () => {
      calls.gate += 1;
      const status = gates.length > 1 ? gates.shift() : gates[0];
      return Promise.resolve({ status: status ?? "NONE", conditions: status === "ERROR" ? ["new_violations: 2, threshold 0"] : [] });
    },
    issues: () => {
      calls.issues += 1;
      return Promise.resolve(scenario.issues ?? []);
    },
  };
  const log: Logger = { append: (event, message) => { events.push(`${event} ${message}`); return {} as ReturnType<Logger["append"]>; } };
  const ctx = {
    log, github, sonar,
    target: { repo: "o/shop", dir: "/unused", sonarKey: "o_shop" },
    sleep: (ms: number) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    now: () => new Date(clock),
  } as unknown as NightContext;
  return { ctx, state, sleeps, events, calls };
}

async function input(code = TEST_CODE) {
  const { dir, sha } = await repo(code);
  return { branch: "alibi/fix-pr-7", dir, sha, title: "Fix PR 7", body: "body", lockedTests: { [TEST_PATH]: sha256(TEST_CODE) } };
}

describe("openDraft", () => {
  it("pushes, reuses the open pull request with the new body, and neither asks SonarQube nor marks it ready", async () => {
    const first = world();
    const draft = await openDraft(first.ctx, await input());
    expect(draft).toMatchObject({ number: 12, isDraft: true });
    expect(first.state.created).toBe(1);

    const again = world({ existingPr: draft });
    await openDraft(again.ctx, { ...(await input()), body: "a person decides" });
    expect(again.state.created).toBe(0);
    expect(again.events.slice(0, 2)).toEqual(["push alibi/fix-pr-7", "body 12 a person decides"]);
    expect(again.state.ready).toBe(0);
    expect(again.calls).toEqual({ analysed: 0, gate: 0, issues: 0 });
  });
});

describe("runGatekeeper", () => {
  it("waits through a stale commit, then reads the gate for the right one and marks the pull request ready", async () => {
    const given = await input();
    const w = world({ analysed: ["old-commit", "old-commit", given.sha], gates: ["OK"] });
    const result = await runGatekeeper(w.ctx, given);
    expect(result).toEqual({ status: "green", prNumber: 12, url: "https://github.test/shop/pull/12", sha: given.sha, issues: [], conditions: [] });
    expect(w.sleeps).toEqual([15_000, 15_000]);
    expect(w.calls.gate).toBe(1);
    expect(w.state.ready).toBe(1);
    expect(w.events[0]).toBe("push alibi/fix-pr-7");
  });

  it("reads nothing from an older analysis even when it was green", async () => {
    const given = await input();
    const w = world({ analysed: ["old-commit"], gates: ["OK"] });
    const result = await runGatekeeper(w.ctx, given);
    expect(result.status).toBe("no_answer");
    expect(w.calls.gate).toBe(0);
    expect(w.state.ready).toBe(0);
  });

  it("returns the open issues when the gate is red, and does not mark ready", async () => {
    const given = await input();
    const issues: GateIssue[] = [{ rule: "typescript:S1854", severity: "MAJOR", message: "Remove this assignment", file: "src/cart.ts", line: 4 }];
    const w = world({ analysed: [given.sha], gates: ["ERROR"], issues });
    const result = await runGatekeeper(w.ctx, given);
    expect(result).toMatchObject({ status: "red", prNumber: 12, sha: given.sha, issues, conditions: ["new_violations: 2, threshold 0"] });
    expect(w.state.ready).toBe(0);
    expect(w.calls.issues).toBe(1);
  });

  it("red then green: the next round reuses the same draft pull request", async () => {
    const given = await input();
    const red = world({ analysed: [given.sha], gates: ["ERROR"] });
    expect((await runGatekeeper(red.ctx, given)).status).toBe("red");
    expect(red.state.created).toBe(1);

    const green = world({ analysed: [given.sha], gates: ["OK"], existingPr: red.state.pr });
    const result = await runGatekeeper(green.ctx, given);
    expect(result.status).toBe("green");
    expect(green.state.created).toBe(0);
    expect(green.state.ready).toBe(1);
  });

  it("keeps waiting while the gate says NONE", async () => {
    const given = await input();
    const w = world({ analysed: [given.sha], gates: ["NONE", "NONE", "OK"] });
    expect((await runGatekeeper(w.ctx, given)).status).toBe("green");
    expect(w.sleeps).toEqual([15_000, 15_000]);
    expect(w.calls.gate).toBe(3);
  });

  it("gives no_answer after ten minutes and never green", async () => {
    const given = await input();
    const w = world({ analysed: [null] });
    const result = await runGatekeeper(w.ctx, given);
    expect(result).toMatchObject({ status: "no_answer", prNumber: 12, issues: [], conditions: [] });
    expect(w.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(10 * 60_000);
    expect(w.state.ready).toBe(0);
    expect(w.events.some((line) => line.startsWith("GATE") && line.includes("did not answer"))).toBe(true);
  });

  it("gives no_answer when the gate stays NONE", async () => {
    const given = await input();
    const w = world({ analysed: [given.sha], gates: ["NONE"] });
    expect((await runGatekeeper(w.ctx, given)).status).toBe("no_answer");
    expect(w.state.ready).toBe(0);
  });

  it("makes one pull request when a crash comes after GitHub created it", async () => {
    const given = await input();
    const first = world({ crashAfterCreate: true, analysed: [given.sha] });
    await expect(runGatekeeper(first.ctx, given)).rejects.toThrow("killed after GitHub");
    expect(first.state.created).toBe(1);

    const second = world({ analysed: [given.sha], existingPr: first.state.pr });
    const result = await runGatekeeper(second.ctx, given);
    expect(result).toMatchObject({ status: "green", prNumber: 12 });
    expect(second.state.created).toBe(0);
    expect(second.events.some((line) => line.startsWith("create"))).toBe(false);
  });

  it("makes the pull request on the second run when the crash came before it was created", async () => {
    const given = await input();
    const first = world({ crashBeforeCreate: true, analysed: [given.sha] });
    await expect(runGatekeeper(first.ctx, given)).rejects.toThrow("killed before");
    expect(first.state.pr).toBeNull();

    const second = world({ analysed: [given.sha], existingPr: first.state.pr });
    expect((await runGatekeeper(second.ctx, given)).status).toBe("green");
    expect(second.state.created).toBe(1);
  });

  it("does not ask GitHub twice when the pull request is already ready", async () => {
    const given = await input();
    const w = world({ analysed: [given.sha], existingPr: { number: 12, url: "u", isDraft: false, headSha: "x" } });
    expect((await runGatekeeper(w.ctx, given)).status).toBe("green");
    expect(w.state.ready).toBe(0);
  });

  it("refuses to mark ready when a blind test in the pushed commit is not the locked one", async () => {
    const given = await input("import { it } from \"vitest\";\nit(\"totals\", () => { /* softened */ });\n");
    const w = world({ analysed: [given.sha], gates: ["OK"] });
    await expect(runGatekeeper(w.ctx, given)).rejects.toThrow(TEST_PATH);
    expect(w.state.ready).toBe(0);
  });

  it("refuses when a locked test is missing from the pushed commit", async () => {
    const given = await input();
    const w = world({ analysed: [given.sha], gates: ["OK"] });
    await expect(runGatekeeper(w.ctx, { ...given, lockedTests: { "tests/blind/other.test.ts": "0".repeat(64) } })).rejects.toThrow("other.test.ts");
    expect(w.state.ready).toBe(0);
  });

  it("does not mark a pull request ready when it is no longer open", async () => {
    const given = await input();
    const w = world({ analysed: [given.sha], gates: ["OK"] });
    const vanishing = { ...w.ctx, github: { ...w.ctx.github, findOpenPr: (() => { let calls = 0; return () => { calls += 1; return Promise.resolve(calls === 1 ? { number: 12, url: "u", isDraft: true, headSha: "x" } : null); }; })() } } as NightContext;
    await expect(runGatekeeper(vanishing, given)).rejects.toThrow("no longer open");
  });
});
