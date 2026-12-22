import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NightContext } from "../src/context.ts";
import { sha256 } from "../src/lib/files.ts";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import type { TirionJob, TirionResult } from "../src/lib/tirion.ts";
import { suiteProblem, testNames, writeBlindSuite } from "../src/roles/blind-writer.ts";
import type { BlindSuite, CaseFile } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const REAL_ROOT = join(import.meta.dirname, "..");
const MARKER = "alibi-marker-aabbccddeeff001122334455";

const GOOD = `import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";

describe("cart", () => {
  it("rejects a missing token", async () => {
    const response = await createApp().request("/cart");
    expect(response.status).toBe(401);
  });
  test.skip("is skipped but still a test", () => {});
});
`;

const FOREIGN = GOOD.replace('import { createApp }', 'import { readFileSync } from "node:fs";\nimport { createApp }');

type Behaviour = (job: TirionJob, attempt: number) => { code?: string; transcript?: string; reply?: Partial<TirionResult> };

function world(behave: Behaviour, marker = MARKER) {
  const root = tempDir();
  const paths = buildPaths("run1", { ALIBI_HOME: join(root, "home") }, join(root, "repo"));
  mkdirSync(join(paths.repoRoot, "prompts"), { recursive: true });
  for (const name of ["prosecutor.md", "intruder.md", "example.test.ts"]) copyFileSync(join(REAL_ROOT, "prompts", name), join(paths.repoRoot, "prompts", name));
  mkdirSync(join(paths.target, "src"), { recursive: true });
  writeFileSync(join(paths.target, "src", "alibi-marker.txt"), `// ${marker}\n`);
  const log = new Log({ file: paths.logJsonl, quiet: true });
  const jobs: { job: TirionJob; task: string }[] = [];
  const ctx = {
    paths, log, env: {},
    target: { repo: "acme/shop", dir: paths.target, sonarKey: "acme_shop" },
    tirion: (job: TirionJob) => {
      const attempt = jobs.length;
      jobs.push({ job, task: readFileSync(job.promptFile, "utf8") });
      const done = behave(job, attempt);
      if (done.code !== undefined) writeFileSync(join(job.cwd, "blind.test.ts"), done.code);
      const transcriptFile = join(root, "transcripts", `${job.id}.jsonl`);
      mkdirSync(dirname(transcriptFile), { recursive: true });
      writeFileSync(transcriptFile, done.transcript ?? "");
      return Promise.resolve({ status: "completed", text: "done", costUsd: 0.25, sessionId: null, transcriptFile, exitCode: 0, inputTokens: 1, outputTokens: 1, ...done.reply } as TirionResult);
    },
  } as unknown as NightContext;
  return { ctx, paths, jobs, logText: () => readFileSync(paths.logJsonl, "utf8") };
}

function caseFile(overrides: Partial<CaseFile> = {}): CaseFile {
  return {
    pr: 7, title: "Limit carts", mergedAt: "t", headSha: "h", mergeSha: "m", parentSha: "p", issue: 3, caseId: "pr-7", pass: 0,
    promise: "A cart holds at most 5 lines.", claim: "done", diff: "", changedFiles: [], apiDoc: "api", securityDoc: "security", ...overrides,
  };
}

const call = (id: string, path: string): string => JSON.stringify({ type: "tool_call", id, tool: "read_slice", input: { path } });
const result = (id: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ type: "tool_result", id, ...extra });

describe("testNames and suiteProblem", () => {
  it("lists test titles written with any quote style and ignores describe blocks", () => {
    expect(testNames(GOOD)).toEqual(["rejects a missing token"]);
    expect(testNames("test('single', () => {});\nit(\"double\", () => {});\nit(`ticks`, () => {});")).toEqual(["single", "double", "ticks"]);
  });

  it("accepts a good file", () => {
    expect(suiteProblem(GOOD)).toBeNull();
  });

  it("names the problem for an empty file, a foreign import, a dynamic load and a file with no test", () => {
    expect(suiteProblem("  \n")).toMatch(/missing or empty/);
    expect(suiteProblem(FOREIGN)).toMatch(/imports node:fs/);
    expect(suiteProblem(`${GOOD}\nconst x = await import("node:fs");`)).toMatch(/dynamic import/);
    expect(suiteProblem(`${GOOD}\nconst y = require("x");`)).toMatch(/dynamic import/);
    expect(suiteProblem('import { describe } from "vitest";\ndescribe("x", () => {});')).toMatch(/no test/);
  });

  it("accepts a bare import of vitest only and rejects any other bare import", () => {
    expect(suiteProblem(`import "vitest";\n${GOOD}`)).toBeNull();
    expect(suiteProblem(`import "./setup.ts";\n${GOOD}`)).toMatch(/imports \.\/setup\.ts/);
  });
});

describe("writeBlindSuite", () => {
  it("runs Tirion in a clean room with the allowlist and returns the suite with its hash", async () => {
    const w = world(() => ({ code: GOOD, transcript: `${call("1", "PROMISE.md")}\n${result("1")}\n${call("2", "/x/y/target/src/app.ts")}\n${result("2", { status: "denied" })}\n` }));
    const suite = await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    expect(suite).toMatchObject({ role: "prosecutor", file: "alibi-prosecutor.test.ts", code: GOOD, sha256: sha256(GOOD), deniedAttempts: 1, leak: null, costUsd: 0.25 });
    expect(w.jobs).toHaveLength(1);
    const { job, task } = w.jobs[0] ?? { job: undefined, task: "" };
    expect(job?.cwd).toBe(w.paths.room("pr-7", "prosecutor"));
    expect(job?.mode).toBe("build");
    expect(job?.role).toBe("prosecutor");
    expect(job?.allowTools).toEqual(["read_slice", "list_dir", "grep", "glob", "write_file", "apply_patch"]);
    expect(job?.denyTools).toEqual(expect.arrayContaining(["shell", "delegate", "memory"]));
    expect(job?.denyTools.some((tool) => job.allowTools.includes(tool))).toBe(false);
    expect(task).toBe(readFileSync(join(w.paths.repoRoot, "prompts", "prosecutor.md"), "utf8"));
    expect(existsSync(join(job?.cwd ?? "", "EARLIER.md"))).toBe(false);
  });

  it("uses the intruder prompt for the intruder", async () => {
    const w = world(() => ({ code: GOOD }));
    await writeBlindSuite(w.ctx, caseFile(), "intruder", []);
    expect(w.jobs[0]?.task).toBe(readFileSync(join(w.paths.repoRoot, "prompts", "intruder.md"), "utf8"));
    expect(w.jobs[0]?.job.id).toBe("pr-7-intruder-1");
  });

  it("records the suite and the room check as evidence", async () => {
    const w = world(() => ({ code: GOOD }));
    await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    const dir = w.paths.evidence("pr-7");
    expect(readFileSync(join(dir, "prosecutor.blind.test.ts"), "utf8")).toBe(GOOD);
    expect(JSON.parse(readFileSync(join(dir, "prosecutor.room-check.json"), "utf8"))).toEqual({ leak: null, deniedAttempts: 0, attempts: 1, problem: null, costUsd: 0.25 });
  });

  it("retries once in the same room and states the problem when the file is unusable", async () => {
    const w = world((_job, attempt) => ({ code: attempt === 0 ? FOREIGN : GOOD }));
    const suite = await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    expect(suite.code).toBe(GOOD);
    expect(suite.costUsd).toBe(0.5);
    expect(w.jobs).toHaveLength(2);
    expect(w.jobs[0]?.job.cwd).toBe(w.jobs[1]?.job.cwd);
    expect(w.jobs[0]?.task).not.toContain("Fix needed");
    expect(w.jobs[1]?.task).toContain("Fix needed");
    expect(w.jobs[1]?.task).toContain("imports node:fs");
  });

  it("fails with a clear error when the retry is unusable too", async () => {
    const w = world(() => ({ code: "" }));
    await expect(writeBlindSuite(w.ctx, caseFile(), "prosecutor", [])).rejects.toThrow(/unusable worker answer for prosecutor: .*missing or empty/);
    expect(w.jobs).toHaveLength(2);
  });

  it("does not accept a file from a worker that did not complete", async () => {
    const w = world(() => ({ code: GOOD, reply: { status: "timeout" } }));
    await expect(writeBlindSuite(w.ctx, caseFile(), "prosecutor", [])).rejects.toThrow(/status timeout/);
  });

  it("discards the suite and logs a leak when a successful call read outside the room", async () => {
    const w = world(() => ({ code: GOOD, transcript: `${call("1", "/somewhere/target/src/app.ts")}\n${result("1", { output: "x" })}\n` }));
    const suite = await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    expect(suite.leak).toMatch(/outside the room/);
    expect(suite.code).toBe("");
    expect(suite.sha256).toBe(sha256(""));
    expect(w.jobs).toHaveLength(1);
    expect(w.logText()).toContain("ROOM_LEAK");
    expect(readFileSync(join(w.paths.evidence("pr-7"), "prosecutor.blind.test.ts"), "utf8")).toBe("");
  });

  it("discards the suite when the marker from the target's source shows up", async () => {
    const w = world(() => ({ code: GOOD, transcript: `${result("1", { output: `// ${MARKER}` })}\n` }));
    const suite = await writeBlindSuite(w.ctx, caseFile(), "intruder", []);
    expect(suite.leak).toMatch(/marker/);
    expect(suite.code).toBe("");
  });

  it("does not treat a denied attempt as a leak", async () => {
    const w = world(() => ({ code: GOOD, transcript: `${call("1", "/somewhere/target/src/app.ts")}\n${result("1", { status: "denied" })}\n` }));
    const suite = await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    expect(suite.leak).toBeNull();
    expect(suite.deniedAttempts).toBe(1);
    expect(suite.code).toBe(GOOD);
  });

  it("gives a cross-examination room EARLIER.md with the names of the earlier tests and says so in the prompt", async () => {
    const earlier: BlindSuite = { role: "prosecutor", file: "alibi-prosecutor.test.ts", sha256: sha256(GOOD), code: GOOD, deniedAttempts: 0, leak: null };
    const w = world(() => ({ code: GOOD }));
    await writeBlindSuite(w.ctx, caseFile({ caseId: "pr-7-x1", pass: 1 }), "prosecutor", [earlier]);
    const room = w.paths.room("pr-7-x1", "prosecutor");
    const notes = readFileSync(join(room, "EARLIER.md"), "utf8");
    expect(notes).toContain("- prosecutor: rejects a missing token");
    expect(w.jobs[0]?.task).toContain("EARLIER.md");
    expect(w.jobs[0]?.task).toContain("boundaries and combinations");
  });

  it("returns the stored suite after a restart instead of running Tirion again, and runs again when the promise changes", async () => {
    const w = world(() => ({ code: GOOD }));
    const first = await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    const again = await writeBlindSuite(w.ctx, caseFile(), "prosecutor", []);
    expect(again).toEqual(first);
    expect(w.jobs).toHaveLength(1);
    expect(w.logText()).toContain("RECEIPT_USED");
    await writeBlindSuite(w.ctx, caseFile({ promise: "A cart holds at most 6 lines." }), "prosecutor", []);
    expect(w.jobs).toHaveLength(2);
  });
});
