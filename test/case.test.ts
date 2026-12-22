import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { runCase } from "../src/case.ts";
import type { CaseResult, GateIssue, MeaningReport, WitnessReport } from "../src/types.ts";
import { DIFF, ENTRY, MEANINGFUL, PASSING, QUOTE, green, makeWorld, outcome, red, ruling, rulingsReply, script } from "./case-world.ts";
import type { Script, World } from "./case-world.ts";
import { tempDir } from "./helpers.ts";

const FAILING = [
  outcome("prosecutor", "is free over 50 dollars", "fail", "fail", "fail", "expected 0 to be 100"),
  outcome("prosecutor", "takes ten percent off", "pass", "pass", "pass"),
  outcome("intruder", "cannot read another order", "pass", "pass", "pass"),
];
const FIXED = { ok: true, branch: "alibi/fix-pr-7", note: "committed", costUsd: 0.5 };
const WORKING_LIMIT = 30 * 60_000;

function world(overrides: Partial<Script> = {}): World {
  return makeWorld(tempDir(), script(overrides));
}

function execute(w: World, roles = w.roles): Promise<CaseResult> {
  return runCase(w.ctx, ENTRY, 0, { roles });
}

function logText(w: World): string {
  return w.read(w.ctx.paths.logJsonl);
}

describe("a case that is proven", () => {
  it("runs every step once, in order, and writes its result", async () => {
    const w = world();
    const result = await execute(w);
    expect(result).toMatchObject({ caseId: "pr-7", verdict: "proven", security: false, rooms: { clean: 2, total: 2, deniedAttempts: 2 } });
    expect(result.reason).toContain("all 3 kept blind tests pass");
    expect(w.calls).toEqual(["docket", "prosecutor", "intruder", "witness", "meaning"]);
    expect(JSON.parse(w.read(w.ctx.paths.result("pr-7")))).toMatchObject({ verdict: "proven" });
    expect(logText(w)).toContain("CASE_START");
    expect(logText(w)).toContain("VERDICT");
  });

  it("sums what the workers and the agents cost", async () => {
    const result = await execute(world());
    expect(result.costUsd).toBeCloseTo(0.1 + 0.1 + 0.01, 6);
  });

  it("returns the stored result of a finished case without running anything again", async () => {
    const w = world();
    const first = await execute(w);
    const before = w.calls.length;
    expect(await execute(w)).toEqual(first);
    expect(w.calls).toHaveLength(before);
  });

  it("is unproven when the passing tests prove nothing", async () => {
    const meaning: MeaningReport = { failsOnParent: 0, planted: 0, caught: 0, meaningful: false, reason: "no kept prosecutor test fails on the parent commit, so a pass proves nothing new" };
    const result = await execute(world({ meaning }));
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("prove nothing");
  });
});

describe("a case that is broken", () => {
  const code = rulingsReply(ruling("is free over 50 dollars", "code_wrong", QUOTE, "the code charges shipping at 60 dollars"));

  it("goes to the fixer and the gatekeeper, retries after a red gate with the issues, and ends ready after a green one", async () => {
    const w = world({
      outcomes: FAILING,
      judge: [code],
      fixer: [{ ...FIXED, sha: "f1" }, { ...FIXED, sha: "f2" }],
      gate: [red("f1"), green("f2")],
    });
    const seen: { round: number; issues: GateIssue[] }[] = [];
    const roles = { ...w.roles, runFixer: async (...args: Parameters<NonNullable<typeof w.roles.runFixer>>) => {
      seen.push({ round: args[4], issues: args[5] });
      return w.roles.runFixer?.(...args) ?? Promise.reject(new Error("no fixer"));
    } };

    const result = await execute(w, roles);

    expect(result.verdict).toBe("broken");
    expect(result.reason).toContain(QUOTE);
    expect(result.fix).toMatchObject({ state: "ready", rounds: 2, gate: "green", prUrl: "https://github.test/shop/pull/12" });
    expect(w.calls.slice(-4)).toEqual(["fixer-1", "gate:f1", "fixer-2", "gate:f2"]);
    expect(seen[0]?.issues).toEqual([]);
    expect(seen[1]?.issues.map((issue) => issue.rule)).toEqual(["typescript:S3776"]);
    expect(result.costUsd).toBeCloseTo(0.1 + 0.1 + 0.01 + 0.01 + 0.5 + 0.5, 6);
  });

  it("gives up after three rounds and says the fix did not finish", async () => {
    const w = world({ outcomes: FAILING, judge: [code], fixer: [{ ok: false, sha: "", branch: "alibi/fix-pr-7", note: "typecheck failed", costUsd: 0.2 }], gate: [] });
    const result = await execute(w);
    expect(result.verdict).toBe("broken");
    expect(result.fix).toMatchObject({ state: "failed", rounds: 3, note: "typecheck failed" });
    expect(w.calls.filter((name) => name.startsWith("fixer-"))).toEqual(["fixer-1", "fixer-2", "fixer-3"]);
  });

  const CONFLICT = { ok: false, conflict: true, sha: "", branch: "alibi/fix-pr-7", note: "the test suite failed", costUsd: 0.2 };
  const REFUSED = { ok: false, sha: "", branch: "alibi/fix-pr-7", note: "typecheck failed", costUsd: 0.2 };
  const calls = (w: World) => w.calls.filter((name) => /^(fixer|gate|draft)/.test(name));

  it("asks a person after a second conflict, with one draft and no gate", async () => {
    const w = world({ outcomes: FAILING, judge: [code], fixer: [CONFLICT, { ...CONFLICT, sha: "f2" }] });
    const result = await execute(w);
    expect(result.fix).toMatchObject({ state: "needs_person", rounds: 2, gate: null, prUrl: "https://github.test/shop/pull/12" });
    expect(calls(w)).toEqual(["fixer-1", "fixer-2", "draft"]);
  });

  it("goes to the gate when the round after a conflict is clean", async () => {
    const w = world({ outcomes: FAILING, judge: [code], fixer: [CONFLICT, { ...FIXED, sha: "f2" }], gate: [green("f2")] });
    const result = await execute(w);
    expect(result.fix).toMatchObject({ state: "ready", rounds: 2 });
    expect(calls(w)).toEqual(["fixer-1", "fixer-2", "gate:f2"]);
  });

  it("gives a first conflict in round 2 one more round, and asks a person when the last round finds the first one", async () => {
    const late = world({ outcomes: FAILING, judge: [code], fixer: [REFUSED, { ...CONFLICT, sha: "f2" }, { ...CONFLICT, sha: "f3" }] });
    expect((await execute(late)).fix).toMatchObject({ state: "needs_person", rounds: 3 });
    expect(calls(late)).toEqual(["fixer-1", "fixer-2", "fixer-3", "draft"]);

    const last = world({ outcomes: FAILING, judge: [code], fixer: [REFUSED, REFUSED, { ...CONFLICT, sha: "f3" }] });
    expect((await execute(last)).fix).toMatchObject({ state: "needs_person", rounds: 3 });
  });

  it("still says a person is needed when the working time ran out in the same round", async () => {
    const w = world({ outcomes: FAILING, judge: [code], fixer: [CONFLICT, { ...CONFLICT, sha: "f2" }], advance: { "fixer-2": WORKING_LIMIT + 60_000 } });
    const result = await execute(w);
    expect(result.fix.state).toBe("needs_person");
    expect(result.fix.note).toContain("A person must decide");
  });

  it("asks the judge again for the tests it gave no ruling, naming them, and rules them unclear if it still does not", async () => {
    const two = [...FAILING.slice(0, 2), outcome("intruder", "cannot read another order", "pass", "fail", "fail", "got 200")];
    const partial = rulingsReply(ruling("is free over 50 dollars", "test_wrong", "", "the test assumed a price"));
    const w = world({ outcomes: two, judge: [partial, partial] });
    const result = await execute(w);
    expect(w.prompts["judge"]).toHaveLength(2);
    expect(w.prompts["judge"]?.[1]).toContain('no ruling for these failed tests: "cannot read another order" (intruder)');
    expect(result.verdict).toBe("disputed");
    expect(result.rulings.map((item) => item.decision)).toEqual(["test_wrong", "unclear"]);
  });

  it("does not call the fixer when the failing test already passes on today's main", async () => {
    const fixedOnMain = [outcome("prosecutor", "is free over 50 dollars", "fail", "fail", "pass", "expected 0 to be 100"), ...FAILING.slice(1)];
    const w = world({ outcomes: fixedOnMain, judge: [code] });
    const result = await execute(w);
    expect(result.verdict).toBe("broken");
    expect(result.fix.state).toBe("already_fixed");
    expect(w.calls.some((name) => name.startsWith("fixer-"))).toBe(false);
  });

  it("is a security finding when the intruder's test is the one that is wrong", async () => {
    const intruder = [FAILING[0], outcome("intruder", "cannot read another order", "pass", "fail", "fail", "got 200")].filter((item) => item !== undefined);
    const reply = rulingsReply(ruling("is free over 50 dollars", "test_wrong", "", "the test assumed a price"), ruling("cannot read another order", "code_wrong", "A customer can read only their own orders.", "it served another customer's order", "intruder"));
    const w = world({ outcomes: intruder, judge: [reply], fixer: [{ ...FIXED, sha: "f1" }], gate: [green("f1")] });
    const result = await execute(w);
    expect(result).toMatchObject({ verdict: "broken", security: true });
  });
});

describe("a case that is disputed or has a wrong test", () => {
  it("is disputed when the judge cannot tell, and never calls the fixer", async () => {
    const unclear = rulingsReply(ruling("is free over 50 dollars", "unclear", QUOTE, "the promise does not say whether 50 itself counts"));
    const w = world({ outcomes: FAILING, judge: [unclear] });
    const result = await execute(w);
    expect(result.verdict).toBe("disputed");
    expect(result.reason).toContain("could not tell");
    expect(w.calls).not.toContain("meaning");
    expect(w.calls.some((name) => name.startsWith("fixer-"))).toBe(false);
  });

  it("drops a test the judge ruled wrong and weighs only the rest", async () => {
    const wrong = rulingsReply(ruling("is free over 50 dollars", "test_wrong", "", "the test assumed 50 dollars itself is free, which the promise does not say"));
    const w = world({ outcomes: FAILING, judge: [wrong] });
    let weighed: WitnessReport | undefined;
    const roles = { ...w.roles, checkMeaning: async (...args: Parameters<NonNullable<typeof w.roles.checkMeaning>>) => {
      weighed = args[3];
      return MEANINGFUL;
    } };
    const result = await execute(w, roles);
    expect(result.verdict).toBe("proven");
    expect(result.rulings.map((item) => item.decision)).toEqual(["test_wrong"]);
    expect(weighed?.outcomes.map((item) => item.name)).toEqual(["takes ten percent off", "cannot read another order"]);
  });

  it("treats a made-up quote as unclear, so the case is disputed", async () => {
    const made = rulingsReply(ruling("is free over 50 dollars", "code_wrong", "Everything is always free.", "the code is wrong"));
    const result = await execute(world({ outcomes: FAILING, judge: [made] }));
    expect(result.verdict).toBe("disputed");
  });
});

describe("a case with tampered tests", () => {
  it("keeps the flag whose quote is a real diff line, drops the one that is not, and still reaches a verdict", async () => {
    const reply = JSON.stringify({ flags: [
      { kind: "weakened_assertion", file: "src/shipping.ts", quote: "+export const free = 50;", reason: "the threshold was lowered" },
      { kind: "other", file: "x.ts", quote: "this line is not in the diff", reason: "invented" },
    ] });
    const w = world({ tamper: [reply] });
    const result = await execute(w);
    expect(result.verdict).toBe("proven");
    const agent = result.tamper.filter((flag) => flag.source === "agent");
    expect(agent.map((flag) => flag.kind)).toEqual(["weakened_assertion"]);
    expect(logText(w)).toContain("dropped a tamper flag");
  });

  it("flags a deleted test by rule without help from the agent", async () => {
    const diff = `${DIFF}diff --git a/test/shipping.test.ts b/test/shipping.test.ts\n--- a/test/shipping.test.ts\n+++ b/test/shipping.test.ts\n@@ -1,3 +1,0 @@\n-it("is free over 100", () => {\n-  expect(1).toBe(1);\n-});\n`;
    const result = await execute(world({ diff }));
    expect(result.tamper.some((flag) => flag.source === "rule" && flag.kind === "deleted_test")).toBe(true);
  });
});

describe("a case that cannot be finished", () => {
  it("is unproven when a blind room leaked, and runs no tests", async () => {
    const w = world({ leaks: "prosecutor" });
    const result = await execute(w);
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("leaked");
    expect(result.rooms).toMatchObject({ clean: 0, total: 1 });
    expect(w.calls).not.toContain("witness");
  });

  it("is unproven when the witness cannot run the tests", async () => {
    const result = await execute(world({ witnessError: "vitest wrote no report" }));
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("could not be run: vitest wrote no report");
  });

  it("asks the agent a second time with the error, and goes on when the second answer is fine", async () => {
    const w = world({ tamper: ["I think it looks fine", '{"flags": []}'] });
    const result = await execute(w);
    expect(result.verdict).toBe("proven");
    expect(w.prompts["tamper-scout"]).toHaveLength(2);
    expect(w.prompts["tamper-scout"]?.[1]).toContain("Your previous answer could not be used");
  });

  it("is unproven when the agent's second answer cannot be read either", async () => {
    const w = world({ tamper: ["no json here", "still no json"] });
    const result = await execute(w);
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("after a second try");
    expect(w.calls).toEqual(["docket"]);
  });

  it("gives a failed model call the same second try, and names it in the reason when both fail", async () => {
    const w = world({ tamper: ["THROW", "THROW"] });
    const result = await execute(w);
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("the model call failed: the provider is down");
  });

  it("is unproven when the judge's answer cannot be read twice", async () => {
    const result = await execute(world({ outcomes: FAILING, judge: ["nope", "nope again"] }));
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("the judge's answer could not be used");
  });

  it("stops after the step that used up the 30 minutes of working time", async () => {
    const w = world({ advance: { prosecutor: WORKING_LIMIT + 60_000 } });
    const result = await execute(w);
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("30 minutes of working time");
    expect(w.calls).toEqual(["docket", "prosecutor"]);
  });

  it("does not count a quota wait as working time", async () => {
    const slow = WORKING_LIMIT + 60_000;
    let waited = 0;
    const w = world({ advance: { prosecutor: slow }, before: (name) => { if (name === "prosecutor") waited += slow; }, quotaWaited: () => waited });
    const result = await execute(w);
    expect(result.verdict).toBe("proven");
  });

  it("is unproven, with the reason, when a role throws", async () => {
    const w = world();
    const roles = { ...w.roles, writeBlindSuite: () => Promise.reject(new Error("unusable worker answer for prosecutor")) };
    const result = await execute(w, roles);
    expect(result.verdict).toBe("unproven");
    expect(result.reason).toContain("unusable worker answer");
  });
});

describe("the checkpoint", () => {
  it("is saved after the steps, and a broken one is deleted and the case starts again", async () => {
    const w = world();
    const checkpoint = w.ctx.paths.checkpoint("pr-7");
    mkdirSync(dirname(checkpoint), { recursive: true });
    writeFileSync(checkpoint, "{ not json");
    const result = await execute(w);
    expect(result.verdict).toBe("proven");
    expect(logText(w)).toContain("could not read the checkpoint");
    const saved = JSON.parse(readFileSync(checkpoint, "utf8")) as { version: number; checkpoint: { nextNodeIds: string[] } };
    expect(saved.version).toBe(1);
    expect(saved.checkpoint.nextNodeIds).toEqual([]);
  });

  it("starts again when the file has the wrong shape", async () => {
    const w = world();
    const checkpoint = w.ctx.paths.checkpoint("pr-7");
    mkdirSync(dirname(checkpoint), { recursive: true });
    writeFileSync(checkpoint, JSON.stringify({ version: 2 }));
    expect((await execute(w)).verdict).toBe("proven");
    expect(logText(w)).toContain("unexpected shape");
  });
});

describe("the outcomes carried into the result", () => {
  it("keeps every outcome the witness reported", async () => {
    const result = await execute(world({ outcomes: PASSING }));
    expect(result.outcomes).toEqual(PASSING);
  });
});
