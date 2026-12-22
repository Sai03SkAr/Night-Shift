import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { readLog } from "../src/ledger.ts";
import type { RunFile } from "../src/ledger.ts";
import { verifyLog } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { DEFAULT_GH_BIN, DEFAULT_SONAR_URL, DEFAULT_TIRION_BIN } from "../src/lib/defaults.ts";
import { MAX_RESTARTS, defaultRunId, isStandIn, parseNightArgs, runNight } from "../src/night.ts";
import type { NightDeps } from "../src/night.ts";
import { tempDir } from "./helpers.ts";

const STUB = fileURLToPath(new URL("./fixtures/stub-shift.ts", import.meta.url));

const WORDS = JSON.stringify({ headline: "A calm night", summary: "Nothing was questioned." });

// The Clerk's model. `reply` is its answer, "THROW" makes the call fail and "HANG" makes it never answer.
function fakeClerk(reply: string, costUsd = 0.02) {
  const agents: string[] = [];
  const model = {
    id: "fake-clerk",
    supports: ["text"],
    async generate(request: ModelRequest): Promise<ModelResponse> {
      agents.push(request.agent?.id ?? "none");
      if (reply === "THROW") throw new Error("the provider is down");
      if (reply === "HANG") return new Promise<ModelResponse>(() => undefined);
      return { content: reply, usage: {}, metadata: { costUsd } };
    },
  } as unknown as ModelProvider;
  return { model, agents };
}

function setup(plan: string[], extraEnv: Record<string, string> = {}, clerk = fakeClerk(WORDS)) {
  const root = tempDir();
  const planFile = join(root, "plan.json");
  writeFileSync(planFile, JSON.stringify(plan));
  const env = { ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs"), ALIBI_STUB_PLAN: planFile, ...extraEnv };
  const sleeps: number[] = [];
  const out: string[] = [];
  const deps: NightDeps = {
    env,
    shift: { program: process.execPath, args: [STUB] },
    now: () => new Date(),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    out: (line) => out.push(line),
    restartDelayMs: 5000,
    heartbeatMs: 3_600_000,
    clerkModel: () => clerk.model,
    clerkTimeoutMs: 5000,
  };
  const paths = buildPaths("night1", env);
  const events = () => readLog(paths.logJsonl).map((entry) => entry.event);
  const page = () => readFileSync(join(paths.report, "index.html"), "utf8");
  const discord = () => readFileSync(join(paths.report, "discord.txt"), "utf8");
  const clerkLines = () => readLog(paths.logJsonl).filter((entry) => entry.step === "clerk");
  return { root, deps, paths, sleeps, out, events, page, discord, clerkLines, clerk };
}

const ARGS = ["--target", "acme/shop", "--run-id", "night1", "--hours", "2", "--canary-hash", "c0ffee"];

describe("a night whose shift finishes", () => {
  it("writes run.json, relays the shift's log lines into one chain, and ends with RUN_END and a ledger", async () => {
    const t = setup(["exit0"]);
    expect(await runNight(ARGS, t.deps)).toBe(0);

    const run = JSON.parse(readFileSync(t.paths.runJson, "utf8")) as RunFile;
    expect(run).toMatchObject({ id: "night1", target: "acme/shop", hours: 2, canaryHash: "c0ffee", standIn: false, once: false, limit: null });
    expect(Date.parse(run.endsAt) - Date.parse(run.startedAt)).toBe(2 * 3_600_000);
    expect(run.finishedAt).not.toBeNull();
    expect(t.events()).toEqual(["RUN_START", "SHIFT_START", "STEP", "RUN_END"]);
    expect(verifyLog(t.paths.logJsonl).ok).toBe(true);
    expect(existsSync(t.paths.ledger)).toBe(true);
    expect(readFileSync(t.paths.logMd, "utf8")).toContain("stub shift 1 does exit0");
  });

  it("passes --limit and --once on to the run", async () => {
    const t = setup(["exit0"]);
    await runNight([...ARGS, "--limit", "4", "--once", "--sonar-key", "shop_key"], t.deps);
    expect(JSON.parse(readFileSync(t.paths.runJson, "utf8"))).toMatchObject({ limit: 4, once: true, sonarKey: "shop_key" });
  });

  it("says STAND-IN MODE at the start, in the log and in the ledger when a tool is replaced", async () => {
    const t = setup(["exit0"], { ALIBI_GH_BIN: "/somewhere/gh" });
    await runNight(ARGS, t.deps);
    expect(t.out[0]).toContain("STAND-IN MODE");
    expect(readFileSync(t.paths.logJsonl, "utf8")).toContain("STAND-IN MODE");
    expect(JSON.parse(readFileSync(t.paths.ledger, "utf8"))).toMatchObject({ run: { standIn: true } });
  });

  it("refuses to start a new run without a target", async () => {
    const t = setup(["exit0"]);
    await expect(runNight(["--run-id", "night1"], t.deps)).rejects.toThrow("--target");
  });
});

describe("a shift that dies", () => {
  it("is started again after a delay each time, and every death is logged as unplanned", async () => {
    const t = setup(["die", "die", "exit0"]);
    expect(await runNight(ARGS, t.deps)).toBe(0);
    expect(t.sleeps).toEqual([5000, 10_000]);
    expect(t.events().filter((event) => event === "SHIFT_DIED")).toHaveLength(2);
    expect(t.events().filter((event) => event === "SHIFT_START")).toHaveLength(3);
    const ledger = JSON.parse(readFileSync(t.paths.ledger, "utf8")) as { restarts: { planned: boolean }[] };
    expect(ledger.restarts.map((restart) => restart.planned)).toEqual([false, false]);
  });

  it("doubles the delay with each death in a row, up to 64 times", async () => {
    const t = setup([...Array.from({ length: 8 }, () => "die"), "exit0"]);
    expect(await runNight(ARGS, t.deps)).toBe(0);
    expect(t.sleeps).toEqual([1, 2, 4, 8, 16, 32, 64, 64].map((factor) => factor * 5000));
  }, 30_000);

  it("starts the delay again after a shift that lived 10 minutes", async () => {
    const t = setup(["die", "die", "die", "die", "exit0"]);
    let later = 0;
    const now = () => new Date(Date.now() + later);
    const out = (line: string) => {
      if (line.includes("stub shift 3 does")) later = 10 * 60_000;
    };
    expect(await runNight(ARGS, { ...t.deps, now, out })).toBe(0);
    expect(t.sleeps).toEqual([5000, 10_000, 5000, 10_000]);
  });

  it("stops after too many deaths, and says so", async () => {
    const t = setup(["die"]);
    expect(await runNight(ARGS, t.deps)).toBe(1);
    expect(t.sleeps).toHaveLength(MAX_RESTARTS);
    const end = readLog(t.paths.logJsonl).at(-1);
    expect(end?.event).toBe("RUN_END");
    expect(end?.message).toContain("stopped restarting");
    expect(end?.message).toContain(`${MAX_RESTARTS + 1} times during the night`);
    expect(end?.message).not.toContain("without a break");
  }, 30_000);

  it("still writes the report when it gave up, because that is not a stop signal", async () => {
    const t = setup(["die"]);
    expect(await runNight(ARGS, t.deps)).toBe(1);
    expect(t.clerk.agents).toEqual(["clerk"]);
    expect(t.page()).toContain("A calm night");
  }, 30_000);
});

describe("the Morning Report", () => {
  it("is written by the Clerk, an agent on the night's model, before RUN_END, and its cost is in the ledger", async () => {
    const t = setup(["exit0"], {}, fakeClerk(WORDS, 0.02));
    expect(await runNight(ARGS, t.deps)).toBe(0);
    expect(t.clerk.agents).toEqual(["clerk"]);
    expect(t.page()).toContain("A calm night");
    expect(t.discord()).toContain("A calm night");
    const entries = readLog(t.paths.logJsonl);
    expect(entries.findIndex((entry) => entry.step === "clerk")).toBeLessThan(entries.findIndex((entry) => entry.event === "RUN_END"));
    expect(t.clerkLines()[0]?.data).toEqual({ costUsd: 0.02, fallback: false });
    expect(JSON.parse(readFileSync(t.paths.ledger, "utf8"))).toMatchObject({ costUsd: 0.02 });
    expect(verifyLog(t.paths.logJsonl).ok).toBe(true);
  });

  it("uses the built-in words and says so in the log when the answer cannot be used", async () => {
    for (const reply of ["I could not do it", JSON.stringify({ headline: "88 bugs", summary: "Wow." })]) {
      const t = setup(["exit0"], {}, fakeClerk(reply));
      expect(await runNight(ARGS, t.deps)).toBe(0);
      expect(t.page()).toContain("A quiet night");
      expect(t.clerkLines()[0]?.message).toContain("could not be used");
      expect(t.clerkLines()[0]?.data).toMatchObject({ fallback: true });
    }
  });

  it("still ends the night with the same exit code and a report when the Clerk's call fails", async () => {
    const t = setup(["exit0"], {}, fakeClerk("THROW"));
    expect(await runNight(ARGS, t.deps)).toBe(0);
    expect(t.page()).toContain("A quiet night");
    expect(t.clerkLines()[0]?.message).toContain("the provider is down");
    expect(existsSync(t.paths.ledger)).toBe(true);
  });

  it("does not wait for a Clerk that hangs", async () => {
    const t = setup(["exit0"], {}, fakeClerk("HANG"));
    const started = Date.now();
    expect(await runNight(ARGS, { ...t.deps, clerkTimeoutMs: 300 })).toBe(0);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(t.page()).toContain("A quiet night");
    expect(t.clerkLines()[0]?.message).toContain("did not answer within");
    expect(t.events().at(-1)).toBe("RUN_END");
  });

  it("keeps the exit code and the ledger when the report cannot be written", async () => {
    const t = setup(["exit0"]);
    mkdirSync(t.paths.run, { recursive: true });
    writeFileSync(t.paths.report, "in the way");
    expect(await runNight(ARGS, t.deps)).toBe(0);
    expect(t.out.some((line) => line.includes("could not write the Morning Report"))).toBe(true);
    expect(existsSync(t.paths.ledger)).toBe(true);
    expect(t.events().at(-1)).toBe("RUN_END");
  });

  it("uses the built-in words after a stop signal and never calls the Clerk", async () => {
    const t = setup(["hang"]);
    const stop = new AbortController();
    const night = runNight(ARGS, { ...t.deps, signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 600));
    stop.abort();
    expect(await night).toBe(1);
    expect(t.clerk.agents).toEqual([]);
    expect(t.page()).toContain("A quiet night");
    expect(t.clerkLines()[0]?.message).toContain("stopped by a signal");
  });
});

describe("the planned crash", () => {
  it("logs PLANNED_CRASH first, then kills the shift once with SIGKILL, and starts it again as a planned restart", async () => {
    const t = setup(["hang", "exit0"]);
    expect(await runNight([...ARGS, "--crash-after", "0.01"], t.deps)).toBe(0);
    const events = t.events();
    expect(events.filter((event) => event === "PLANNED_CRASH")).toHaveLength(1);
    expect(events.indexOf("PLANNED_CRASH")).toBeLessThan(events.indexOf("SHIFT_DIED"));
    const died = readLog(t.paths.logJsonl).find((entry) => entry.event === "SHIFT_DIED");
    expect(died?.data).toMatchObject({ planned: true, signal: "SIGKILL" });
    expect(events.filter((event) => event === "SHIFT_START")).toHaveLength(2);
    expect(verifyLog(t.paths.logJsonl).ok).toBe(true);
  });

  it("keeps the plain delay, also after unexpected deaths", async () => {
    const t = setup(["die", "die", "hang", "exit0"]);
    expect(await runNight([...ARGS, "--crash-after", "0.05"], t.deps)).toBe(0);
    expect(t.sleeps).toEqual([5000, 10_000, 5000]);
  });

  it("does not crash a second time when the night is continued with the same run id", async () => {
    const t = setup(["hang", "exit0", "exit0"]);
    await runNight([...ARGS, "--crash-after", "0.01"], t.deps);
    await runNight(["--run-id", "night1", "--crash-after", "0.01"], t.deps);
    const events = t.events();
    expect(events.filter((event) => event === "PLANNED_CRASH")).toHaveLength(1);
    expect(events.filter((event) => event === "RUN_START")).toHaveLength(2);
    expect(readLog(t.paths.logJsonl).filter((entry) => entry.event === "RUN_START").at(-1)?.message).toContain("Continuing");
  });
});

describe("continuing and stopping", () => {
  it("continues a run from its own run.json, keeping its start and end", async () => {
    const t = setup(["exit0", "exit0"]);
    await runNight(ARGS, t.deps);
    const first = JSON.parse(readFileSync(t.paths.runJson, "utf8")) as RunFile;
    await runNight(["--run-id", "night1"], t.deps);
    const second = JSON.parse(readFileSync(t.paths.runJson, "utf8")) as RunFile;
    expect(second).toMatchObject({ target: "acme/shop", hours: 2, startedAt: first.startedAt, endsAt: first.endsAt });
  });

  it("stops the shift and ends the night when told to, without restarting", async () => {
    const t = setup(["hang"]);
    const stop = new AbortController();
    const night = runNight(ARGS, { ...t.deps, signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 600));
    stop.abort();
    expect(await night).toBe(1);
    expect(t.events().at(-1)).toBe("RUN_END");
    expect(readLog(t.paths.logJsonl).at(-1)?.message).toContain("stopped by a signal");
    expect(t.events()).not.toContain("SHIFT_DIED");
  });

  it("writes a heartbeat while it runs", async () => {
    const t = setup(["hang"]);
    const stop = new AbortController();
    const night = runNight(ARGS, { ...t.deps, heartbeatMs: 100, signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 700));
    stop.abort();
    await night;
    expect(t.events()).toContain("HEARTBEAT");
  });
});

describe("options", () => {
  it("reads every flag and applies the defaults", () => {
    expect(parseNightArgs(["--target", "a/b"])).toEqual({ target: "a/b", sonarKey: null, hours: 8.5, crashAfterMinutes: 0, runId: null, canaryHash: "", limit: null, once: false });
    expect(parseNightArgs(["--target", "a/b", "--hours", "3", "--crash-after", "60", "--limit", "5", "--once", "--run-id", "x", "--canary-hash", "h", "--sonar-key", "k"])).toEqual({
      target: "a/b", sonarKey: "k", hours: 3, crashAfterMinutes: 60, runId: "x", canaryHash: "h", limit: 5, once: true,
    });
  });

  it("rejects unknown flags and numbers that are not numbers", () => {
    expect(() => parseNightArgs(["--bogus"])).toThrow();
    expect(() => parseNightArgs(["--hours", "lots"])).toThrow("--hours");
    expect(() => parseNightArgs(["--crash-after", "-1"])).toThrow("--crash-after");
  });

  it("does not call a variable set to its real default a stand-in", () => {
    expect(isStandIn({ ALIBI_TIRION_BIN: DEFAULT_TIRION_BIN, ALIBI_GH_BIN: DEFAULT_GH_BIN, ALIBI_SONAR_URL: DEFAULT_SONAR_URL })).toBe(false);
    expect(isStandIn({ ALIBI_TIRION_BIN: DEFAULT_TIRION_BIN, ALIBI_SONAR_URL: "http://127.0.0.1:1" })).toBe(true);
    expect(isStandIn({ ALIBI_GH_BIN: `${DEFAULT_GH_BIN}-fake` })).toBe(true);
  });

  it("knows a stand-in run from a real one, and names a run id from the time", () => {
    expect(isStandIn({})).toBe(false);
    expect(isStandIn({ ALIBI_TIRION_BIN: "" })).toBe(false);
    expect(isStandIn({ ALIBI_SONAR_URL: "http://127.0.0.1:1" })).toBe(true);
    expect(isStandIn({ ALIBI_GH_BIN: "/tmp/standin/gh.ts" })).toBe(true);
    expect(defaultRunId(new Date("2026-12-22T21:30:45Z"))).toBe("2026-12-22-2130-night");
  });
});
