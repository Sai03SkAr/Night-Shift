import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classify, isQuota, modelFor, runTirion, workerEnv } from "../src/lib/tirion.ts";
import { harness, isAlive, trackPid } from "./helpers.ts";

const MINUTE = 60_000;

describe("runTirion", () => {
  it("returns the answer, cost and session from the result file, and writes the transcript", async () => {
    const h = harness([{ do: "ok", text: "the answer", costUsd: 0.25 }]);
    const result = await runTirion(h.job("a"), h.ctx);
    expect(result).toMatchObject({ status: "completed", text: "the answer", costUsd: 0.25, sessionId: "sess_fake0", exitCode: 0 });
    expect(readFileSync(result.transcriptFile, "utf8")).toContain("stream_header");
    const [call] = h.calls();
    expect(call?.argv).toEqual(expect.arrayContaining(["--format", "jsonl", "--mode", "build", "--allow-tool", "read_slice", "--deny-tool", "shell", "--no-subagents", "--no-memory-auto-save"]));
    expect(call?.cwd).toBe(h.paths.room("pr-1", "prosecutor").replace(/^\/var\//, "/private/var/"));
    expect(readFileSync(h.paths.logJsonl, "utf8")).toContain("WORKER_END");
    expect(existsSync(h.paths.workerJson)).toBe(true);
  });

  it("passes a JSON output schema as a file", async () => {
    const h = harness([{ do: "ok" }]);
    await runTirion(h.job("s", { schema: { type: "object" } }), h.ctx);
    const call = h.calls()[0];
    const at = call?.argv.indexOf("--output-schema") ?? -1;
    expect(at).toBeGreaterThan(-1);
    const file = (call?.argv[at + 1] ?? "").slice(1);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ type: "object" });
  });

  it("gives the worker no GitHub, SonarQube or model secrets, only the allowlist and ALIBI_*", async () => {
    const h = harness([{ do: "ok" }], {
      env: { GITHUB_TOKEN: "ghp_secret", GH_TOKEN: "x", SONAR_TOKEN: "sqp_secret", OPENAI_API_KEY: "sk-secret", ANTHROPIC_API_KEY: "sk-ant-secret", ALIBI_MAX_USD: "5" },
    });
    await runTirion(h.job("env"), h.ctx);
    const env = h.calls()[0]?.env ?? {};
    for (const name of ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) expect(env).not.toHaveProperty(name);
    expect(JSON.stringify(env)).not.toContain("secret");
    expect(env["ALIBI_MAX_USD"]).toBe("5");
    expect(env["PATH"]).toBeDefined();
    const ghConfig = env["GH_CONFIG_DIR"] ?? "";
    expect(ghConfig).toContain("gh-empty");
    expect(readdirSync(ghConfig)).toEqual([]);
  });

  it("waits and retries after a quota answer, then succeeds", async () => {
    const h = harness([{ do: "quota" }, { do: "ok", text: "done" }]);
    const result = await runTirion(h.job("q"), h.ctx);
    expect(result).toMatchObject({ status: "completed", text: "done" });
    expect(h.sleeps).toEqual([5 * MINUTE]);
    expect(h.calls()).toHaveLength(2);
    expect(readFileSync(h.paths.logJsonl, "utf8")).toContain("QUOTA_WAIT");
  });

  it("recognises a quota answer from its wording alone and adds the cost of every attempt", async () => {
    const h = harness([{ do: "quota", style: "words", costUsd: 0.1 }, { do: "ok", costUsd: 0.2 }]);
    const result = await runTirion(h.job("w"), h.ctx);
    expect(result.status).toBe("completed");
    expect(result.costUsd).toBeCloseTo(0.3);
  });

  it("waits 5, 15, then 30 minutes and keeps waiting 30 until the night is over", async () => {
    const h = harness([{ do: "quota" }], { nightOver: (sleeps) => sleeps.length >= 5 });
    const result = await runTirion(h.job("night"), h.ctx);
    expect(h.sleeps).toEqual([5, 15, 30, 30, 30].map((minutes) => minutes * MINUTE));
    expect(result.status).toBe("quota");
  });

  it("waits out an outage that has no known message, then succeeds", async () => {
    const waited: number[] = [];
    const h = harness([{ do: "silent" }, { do: "silent" }, { do: "ok", text: "back" }], { nightOver: () => false });
    const result = await runTirion(h.job("out"), { ...h.ctx, onQuotaWait: (ms) => waited.push(ms) });
    expect(result).toMatchObject({ status: "completed", text: "back" });
    expect(h.sleeps).toEqual([5 * MINUTE, 15 * MINUTE]);
    expect(waited).toEqual(h.sleeps);
    const log = readFileSync(h.paths.logJsonl, "utf8");
    expect(log).toContain("QUOTA_WAIT");
    expect(log).toContain("no answer from the provider; waiting 5 minutes");
  });

  it("stops waiting out an outage when the night is over", async () => {
    const h = harness([{ do: "silent" }], { nightOver: (sleeps) => sleeps.length >= 2 });
    expect((await runTirion(h.job("over"), h.ctx)).status).toBe("failed");
    expect(h.sleeps).toEqual([5 * MINUTE, 15 * MINUTE]);
  });

  it("returns the failure after 12 outage waits in one job", async () => {
    const h = harness([{ do: "silent" }], { nightOver: () => false });
    expect((await runTirion(h.job("twelve"), h.ctx)).status).toBe("failed");
    expect(h.sleeps).toHaveLength(12);
    expect(h.calls()).toHaveLength(13);
  }, 30_000);

  const notOver = (): boolean => false;
  it.each([
    ["the worker wrote output", { do: "fail" }, notOver],
    ["the result has no usage", { do: "silent", noUsage: true }, notOver],
    ["nothing says when the night is over", { do: "silent" }, undefined],
  ])("fails at once when %s", async (_why, step, nightOver) => {
    const h = harness([step], nightOver === undefined ? {} : { nightOver });
    expect((await runTirion(h.job("once"), h.ctx)).status).toBe("failed");
    expect(h.calls()).toHaveLength(1);
    expect(h.sleeps).toEqual([]);
  });

  it("waits after the last resume of a silent lost connection, then may resume 3 times again", async () => {
    const lost = { do: "silent", code: 75 };
    const h = harness([lost, lost, lost, lost, lost, { do: "ok" }], { nightOver: () => false });
    expect((await runTirion(h.job("again"), h.ctx)).status).toBe("completed");
    expect(h.sleeps).toEqual([30_000, 60_000, 90_000, 5 * MINUTE, 30_000]);
    expect(h.calls()[4]?.argv).not.toContain("--resume");
    expect(h.calls()[5]?.argv).toContain("--resume");
  });

  it("waits and resumes the same session after a lost connection, at most 3 times", async () => {
    const h = harness([{ do: "exit75" }, { do: "ok", text: "back" }]);
    const result = await runTirion(h.job("c"), h.ctx);
    expect(result).toMatchObject({ status: "completed", text: "back" });
    expect(h.sleeps).toHaveLength(1);
    const second = h.calls()[1]?.argv ?? [];
    expect(second[second.indexOf("--resume") + 1]).toBe("sess_fake0");

    const never = harness([{ do: "exit75" }]);
    const gave = await runTirion(never.job("c2"), never.ctx);
    expect(gave).toMatchObject({ status: "connection", exitCode: 75 });
    expect(never.calls()).toHaveLength(4);
    expect(never.sleeps).toHaveLength(3);
  });

  it.each(["provider stream failed: connection reset", "the run stopped before it answered"])("treats %j as a lost connection and resumes the same session", async (error) => {
    const h = harness([{ do: "error", text: error }, { do: "ok", text: "back" }]);
    const result = await runTirion(h.job("stream"), h.ctx);
    expect(result).toMatchObject({ status: "completed", text: "back" });
    expect(h.sleeps).toHaveLength(1);
    const [first, second] = h.calls();
    expect(first?.argv).toContain("@" + h.job("stream").promptFile);
    const argv = second?.argv ?? [];
    expect(argv[argv.indexOf("--resume") + 1]).toBe("sess_fake0");
    const prompt = argv[argv.indexOf("--prompt") + 1] ?? "";
    expect(prompt).toContain("background command has ended");
    expect(prompt).toContain("do not wait for it");
    expect(prompt).toContain("under 90 seconds");
  });

  it("still reports an ordinary failure text as failed", async () => {
    const h = harness([{ do: "error", text: "the model refused" }]);
    expect((await runTirion(h.job("plain"), h.ctx)).status).toBe("failed");
    expect(h.calls()).toHaveLength(1);
  });

  it("passes a model only when one is chosen: by role, then ALIBI_MODEL, and never otherwise", async () => {
    const none = harness([{ do: "ok" }]);
    await runTirion(none.job("m0", { role: "judge" }), none.ctx);
    expect(none.calls()[0]?.argv).not.toContain("--build-base-model");
    expect(none.calls()[0]?.argv).not.toContain("--build-provider-profile");

    const env = { ALIBI_MODELS: "prosecutor=claude-sonnet-5-5, intruder=claude-haiku-5-5", ALIBI_MODEL: "claude-opus-5" };
    const named = harness([{ do: "ok" }], { env });
    await runTirion(named.job("m1", { role: "intruder" }), named.ctx);
    const argv = named.calls()[0]?.argv ?? [];
    expect(argv[argv.indexOf("--build-provider-profile") + 1]).toBe("claude-plan");
    expect(argv[argv.indexOf("--build-base-model") + 1]).toBe("claude-haiku-5-5");

    const fallback = harness([{ do: "ok" }], { env: { ...env, ALIBI_PROVIDER_PROFILE: "claude-api" } });
    await runTirion(fallback.job("m2", { role: "fixer" }), fallback.ctx);
    const second = fallback.calls()[0]?.argv ?? [];
    expect(second[second.indexOf("--build-provider-profile") + 1]).toBe("claude-api");
    expect(second[second.indexOf("--build-base-model") + 1]).toBe("claude-opus-5");
  });

  it("reports a timeout (143) and a plain failure without retrying", async () => {
    const timeout = harness([{ do: "exit143" }]);
    expect(await runTirion(timeout.job("t"), timeout.ctx)).toMatchObject({ status: "timeout", exitCode: 143 });
    expect(timeout.sleeps).toEqual([]);

    const failed = harness([{ do: "fail" }]);
    expect(await runTirion(failed.job("f"), failed.ctx)).toMatchObject({ status: "failed", exitCode: 1, text: "the worker failed" });
    expect(failed.calls()).toHaveLength(1);
  });

  it("leaves no detached child of a finished worker alive once it has returned", async () => {
    const h = harness([{ do: "ok" }]);
    const pidFile = join(h.root, "child.pid");
    writeFileSync(join(h.root, "plan.json"), JSON.stringify({ steps: [{ do: "detach", pidFile }] }));
    const result = await runTirion(h.job("detach"), h.ctx);
    expect(result.status).toBe("completed");
    const child = Number(readFileSync(pidFile, "utf8"));
    trackPid(child);
    expect(isAlive(child)).toBe(false);
  });

  it("runs jobs one at a time", async () => {
    const h = harness([{ do: "ok" }]);
    const [a, b] = await Promise.all([runTirion(h.job("one"), h.ctx), runTirion(h.job("two"), h.ctx)]);
    expect([a.status, b.status]).toEqual(["completed", "completed"]);
  });
});

describe("modelFor", () => {
  it("reads ALIBI_MODELS, ignores malformed entries and falls back to ALIBI_MODEL", () => {
    expect(modelFor({ ALIBI_MODELS: "judge=a,broken,=x,clerk=", ALIBI_MODEL: "z" }, "judge")).toBe("a");
    expect(modelFor({ ALIBI_MODELS: "judge=a,broken,=x,clerk=", ALIBI_MODEL: "z" }, "clerk")).toBe("z");
    expect(modelFor({ ALIBI_MODEL: "z" }, undefined)).toBe("z");
    expect(modelFor({ ALIBI_MODEL: " " }, "judge")).toBeUndefined();
    expect(modelFor({}, "judge")).toBeUndefined();
  });
});

describe("classification", () => {
  it("builds the worker environment from an allowlist", () => {
    expect(workerEnv({ PATH: "/bin", HOME: "/h", TOKEN: "x", ALIBI_A: "1", LANG: undefined }, "/gh")).toEqual({ PATH: "/bin", HOME: "/h", ALIBI_A: "1", GH_CONFIG_DIR: "/gh" });
  });

  it("passes the Claude config folder, a path and not a token, so a login outside the default folder is found", () => {
    expect(workerEnv({ CLAUDE_CONFIG_DIR: "/home/me/.claude-work", ANTHROPIC_API_KEY: "sk-ant-secret", CLAUDE_CODE_OAUTH_TOKEN: "t" }, "/gh")).toEqual({ CLAUDE_CONFIG_DIR: "/home/me/.claude-work", GH_CONFIG_DIR: "/gh" });
  });

  it("detects quota from exit_classification, outcome or wording", () => {
    expect(isQuota({ exit_classification: "quota_exhausted" })).toBe(true);
    expect(isQuota({ outcome: { status: "failed", reason: "rate_limit" } })).toBe(true);
    expect(isQuota({ error: "Usage limit reached for this plan" })).toBe(true);
    expect(isQuota({ final_text: "I am out of quota" })).toBe(true);
    expect(isQuota({ exit_classification: "failure", outcome: { status: "failed" }, error: "provider stream failed" })).toBe(false);
  });

  it.each([
    "Your Claude plan's limit is reached · resets in 2h",
    "Your Claude plan's extra usage limit is reached · try again once it resets",
    "claude-plan is out of quota",
    "Sonnet's weekly limit reached",
    "You've hit your session limit · resets 11:20pm",
    "reached your 5-hour usage limit",
    "Claude's service didn't take the request · try again in a moment",
  ])("waits on the real message %j, with either apostrophe and behind a prefix", (message) => {
    for (const error of [message, message.replaceAll("'", "’"), `provider stream failed: ${message}`]) {
      expect(classify(1, { exit_classification: "failure", outcome: { status: "failed" }, error })).toBe("quota");
    }
  });

  it("does not look for the new messages in the worker's answer", () => {
    for (const final_text of ["The limit is reached after ten items", "You've hit your session limit", "Claude's service didn't take the request"]) {
      expect(classify(1, { final_text })).toBe("failed");
    }
  });

  it("maps exit codes and outcomes to a status", () => {
    expect(classify(0, { outcome: { status: "completed" } })).toBe("completed");
    expect(classify(0, undefined)).toBe("failed");
    expect(classify(143, undefined)).toBe("timeout");
    expect(classify(75, { outcome: { status: "failed" } })).toBe("connection");
    expect(classify(1, { exit_classification: "quota" })).toBe("quota");
    expect(classify(1, { outcome: "failed" })).toBe("failed");
    expect(classify(1, { exit_classification: "failure", outcome: { status: "failed" }, error: "provider stream failed" })).toBe("connection");
    expect(classify(1, { error: "stopped before it answered" })).toBe("connection");
  });
});
