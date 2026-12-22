import { afterEach, describe, expect, it, vi } from "vitest";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { CLERK_TIMEOUT_MS } from "../src/morning.ts";
import { HEARTBEAT_MS, RESTART_DELAY_MS, defaultDeps } from "../src/night.ts";
import { tempDir } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the night's default parts", () => {
  it("start the real shift program with this node and use the documented timings", () => {
    const deps = defaultDeps({});
    expect(deps.shift.program).toBe(process.execPath);
    expect(deps.shift.args).toHaveLength(1);
    expect(deps.shift.args[0]).toMatch(/src[\\/]shift\.ts$/);
    expect(deps.heartbeatMs).toBe(HEARTBEAT_MS);
    expect(deps.clerkTimeoutMs).toBe(CLERK_TIMEOUT_MS);
    expect(deps.restartDelayMs).toBe(RESTART_DELAY_MS);
  });

  it("take the restart delay from ALIBI_RESTART_DELAY_MS only when it is a number of at least 0", () => {
    expect(defaultDeps({ ALIBI_RESTART_DELAY_MS: "250" }).restartDelayMs).toBe(250);
    expect(defaultDeps({ ALIBI_RESTART_DELAY_MS: "0" }).restartDelayMs).toBe(0);
    expect(defaultDeps({ ALIBI_RESTART_DELAY_MS: "-5" }).restartDelayMs).toBe(RESTART_DELAY_MS);
    expect(defaultDeps({ ALIBI_RESTART_DELAY_MS: "soon" }).restartDelayMs).toBe(RESTART_DELAY_MS);
  });

  it("read the clock, wait on a timer and print lines to the console", async () => {
    const deps = defaultDeps({});
    expect(Math.abs(deps.now().getTime() - Date.now())).toBeLessThan(1000);
    const started = Date.now();
    await deps.sleep(30);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    deps.out("hello night");
    expect(out).toHaveBeenCalledWith("hello night");
  });

  it("give the Clerk a model that answers through Tirion's receipts folder", () => {
    const root = tempDir();
    const env = { ALIBI_HOME: root };
    const paths = buildPaths("night1", env, root);
    const log = new Log({ file: paths.logJsonl, quiet: true });
    const model = defaultDeps(env).clerkModel(paths, log);
    expect(typeof model.id).toBe("string");
    expect(typeof model.generate).toBe("function");
  });
});
