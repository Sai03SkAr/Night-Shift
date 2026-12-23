import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import type { Roles } from "../src/case/steps.ts";
import type { NightContext } from "../src/context.ts";
import { sha256 } from "../src/lib/files.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { lockedTests } from "../src/roles/fixer.ts";
import type { BlindRole, BlindSuite, CaseFile, DocketEntry, GateResult, MeaningReport, TestOutcome, WitnessReport } from "../src/types.ts";

export const PROMISE = "Orders over 50 dollars get free shipping. A coupon takes ten percent off the cart total.";
export const QUOTE = "Orders over 50 dollars get free shipping.";
export const ENTRY: DocketEntry = { pr: 7, title: "Free shipping", mergedAt: "2026-12-20T10:00:00Z", headSha: "h7", mergeSha: "m7", parentSha: "p7", issue: 3 };
export const DIFF = "diff --git a/src/shipping.ts b/src/shipping.ts\n--- a/src/shipping.ts\n+++ b/src/shipping.ts\n@@ -1,1 +1,1 @@\n-export const free = 100;\n+export const free = 50;\n";

const CODE: Record<BlindRole, string> = {
  prosecutor: 'import { it } from "vitest";\nit("is free over 50 dollars", () => {});\nit("takes ten percent off", () => {});\n',
  intruder: 'import { it } from "vitest";\nit("cannot read another order", () => {});\n',
};

export function outcome(role: BlindRole, name: string, parent: TestOutcome["parent"], merge: TestOutcome["merge"], main: TestOutcome["main"], message = ""): TestOutcome {
  return { role, name, parent, merge, main, message };
}

export const PASSING: TestOutcome[] = [
  outcome("prosecutor", "is free over 50 dollars", "fail", "pass", "pass"),
  outcome("prosecutor", "takes ten percent off", "pass", "pass", "pass"),
  outcome("intruder", "cannot read another order", "pass", "pass", "pass"),
];

export const MEANINGFUL: MeaningReport = { failsOnParent: 1, planted: 2, caught: 2, meaningful: true, reason: "a kept prosecutor test fails on the parent; 2 of 2 planted bugs were caught" };

export interface FixerReply { ok: boolean; sha: string; branch: string; note: string; costUsd: number; conflict?: boolean }

export interface Script {
  tamper: string[];
  judge: string[];
  outcomes: TestOutcome[];
  witnessError: string | null;
  leaks: BlindRole | null;
  meaning: MeaningReport;
  fixer: FixerReply[];
  gate: GateResult[];
  diff: string;
  // Milliseconds the clock moves forward inside a role call, by call name.
  advance: Record<string, number>;
  // Seen before every role call; the child-process test uses it to hang or count.
  before?: (name: string) => Promise<void> | void;
  quotaWaited?: () => number;
}

export function script(overrides: Partial<Script> = {}): Script {
  return { tamper: ['{"flags": []}'], judge: ['{"rulings": []}'], outcomes: PASSING, witnessError: null, leaks: null, meaning: MEANINGFUL, fixer: [], gate: [], diff: DIFF, advance: {}, ...overrides };
}

export function green(sha = "f1"): GateResult {
  return { status: "green", prNumber: 12, url: "https://github.test/shop/pull/12", sha, issues: [], conditions: [] };
}

export function red(sha = "f1"): GateResult {
  return { status: "red", prNumber: 12, url: "https://github.test/shop/pull/12", sha, issues: [{ rule: "typescript:S3776", severity: "MAJOR", message: "too complex", file: "src/shipping.ts", line: 3 }], conditions: ["new_violations: 1, threshold 0"] };
}

export function ruling(test: string, decision: string, quote: string, reason: string, role: BlindRole = "prosecutor"): Record<string, string> {
  return { role, test, decision, quote, reason };
}

export function rulingsReply(...items: Record<string, string>[]): string {
  return JSON.stringify({ rulings: items });
}

function next<T>(list: T[], index: number): T {
  const item = list[Math.min(index, list.length - 1)];
  if (item === undefined) throw new Error("the script has no more replies");
  return item;
}

export interface World {
  ctx: NightContext;
  roles: Partial<Roles>;
  calls: string[];
  prompts: Record<string, string[]>;
  clock: { ms: number };
  script: Script;
  read(path: string): string;
}

// A night context with no outside world: fake roles, a scripted model, a clock the script can move.
export function makeWorld(root: string, scripted: Script, counters: { calls?: string[] } = {}): World {
  const env = { ...process.env, ALIBI_HOME: join(root, "home") };
  const paths = buildPaths("run1", env, join(root, "repo"));
  const log = new Log({ file: paths.logJsonl, md: paths.logMd, quiet: true });
  const clock = { ms: 0 };
  const base = Date.parse("2026-12-22T22:00:00Z");
  const calls = counters.calls ?? [];
  const prompts: Record<string, string[]> = {};
  const used: Record<string, number> = {};
  const seen = (name: string): number => {
    used[name] = (used[name] ?? 0) + 1;
    return used[name] - 1;
  };

  const model: ModelProvider = {
    id: "fake-model",
    supports: ["text"],
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const id = request.agent.id;
      const last = request.messages.at(-1);
      const text = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content);
      (prompts[id] ??= []).push(text);
      await scripted.before?.(id);
      const list = id === "judge" ? scripted.judge : scripted.tamper;
      const reply = next(list, seen(id));
      if (reply === "THROW") throw new Error("the provider is down");
      return { content: reply, usage: {}, metadata: { costUsd: 0.01 } };
    },
  } as unknown as ModelProvider;

  const called = async (name: string): Promise<void> => {
    calls.push(name);
    clock.ms += scripted.advance[name] ?? 0;
    await scripted.before?.(name);
  };

  const file = (entry: DocketEntry, pass: number): CaseFile => ({
    ...entry, caseId: pass === 0 ? `pr-${entry.pr}` : `pr-${entry.pr}-x${pass}`, pass, promise: PROMISE, claim: "I changed the free shipping line.",
    diff: scripted.diff, changedFiles: ["src/shipping.ts"], apiDoc: "Shipping costs 5 dollars on every order.", securityDoc: "A customer can read only their own orders.",
  });

  const roles: Partial<Roles> = {
    buildCase: async (_ctx, entry, pass) => {
      await called("docket");
      return file(entry, pass);
    },
    writeBlindSuite: async (_ctx, _file, role) => {
      await called(role);
      const code = scripted.leaks === role ? "" : CODE[role];
      const suite: BlindSuite = { role, file: `alibi-${role}.test.ts`, sha256: sha256(code), code, deniedAttempts: 1, leak: scripted.leaks === role ? "read ../target/src/app.ts" : null };
      return { ...suite, costUsd: 0.1 };
    },
    runWitness: async () => {
      await called("witness");
      const report: WitnessReport = { outcomes: scripted.outcomes, error: scripted.witnessError };
      return report;
    },
    checkMeaning: async () => {
      await called("meaning");
      return scripted.meaning;
    },
    runFixer: async (_ctx, _file, _suites, _failed, round) => {
      await called(`fixer-${round}`);
      return { conflict: false, ...next(scripted.fixer, round - 1) };
    },
    openDraft: async () => {
      await called("draft");
      return { number: 12, url: "https://github.test/shop/pull/12", isDraft: true, headSha: "" };
    },
    lockedTests,
    runGatekeeper: async (_ctx, input) => {
      await called(`gate:${input.sha}`);
      return next(scripted.gate, calls.filter((name) => name.startsWith("gate:")).length - 1);
    },
  };

  const ctx = {
    paths, log, env, target: { repo: "o/shop", dir: join(root, "target"), sonarKey: "shop" },
    github: {}, sonar: {}, tirion: () => Promise.reject(new Error("no worker in this test")),
    model, sleep: () => Promise.resolve(), now: () => new Date(base + clock.ms),
    ...(scripted.quotaWaited === undefined ? {} : { quotaWaitedMs: scripted.quotaWaited }),
  } as unknown as NightContext;

  return { ctx, roles, calls, prompts, clock, script: scripted, read: (path) => (existsSync(path) ? readFileSync(path, "utf8") : "") };
}
