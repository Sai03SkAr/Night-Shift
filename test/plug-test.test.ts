import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { conclude, finishedSteps, killShift, main, planFor, verdictChecks } from "../src/plug-test.ts";
import type { Check } from "../src/plug-test.ts";
import type { Ledger } from "../src/types.ts";
import { tempDir, trackPid } from "./helpers.ts";

function printed(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call) => String(call[0])).join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("conclude", () => {
  const passing: Check = { name: "the log chain", expected: "intact", actual: "intact, 77 lines", ok: true };
  const failing: Check = { name: "verdicts", expected: "#1 proven, #2 broken", actual: "#1 proven, #2 proven", ok: false };

  it("exits 0 and says the plug test passed when every check passed", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(conclude([passing], ["ignored"])).toBe(0);
    const text = printed(out);
    expect(text).toContain("PASS  the log chain  intact, 77 lines");
    expect(text).toContain("Plug test passed.");
    expect(text).not.toContain("expected:");
    expect(text).not.toContain("ignored");
  });

  it("exits 1, shows what was expected and the night's last output when a check failed", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const output = Array.from({ length: 30 }, (_, index) => `night line ${index}`);
    expect(conclude([passing, failing], output)).toBe(1);
    const text = printed(out);
    expect(text).toContain("PASS  the log chain");
    expect(text).toContain("FAIL  verdicts       #1 proven, #2 proven   (expected: #1 proven, #2 broken)");
    expect(text).toContain("Plug test FAILED: 1 check(s).");
    expect(text).toContain("night line 29");
    expect(text).toContain("night line 5");
    expect(text).not.toContain("night line 4\n");
  });
});

describe("main", () => {
  it("runs a whole stand-in night, passes every check and leaves no folder behind", async () => {
    const scratch = tempDir();
    vi.stubEnv("TMPDIR", scratch);
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await main([])).toBe(0);
    const text = printed(out);
    const rows = text.split("\n").filter((line) => /^(PASS|FAIL) {2}/.test(line));
    expect(rows.length).toBeGreaterThanOrEqual(15);
    expect(rows.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(text).toContain("PASS  the shift was killed with SIGKILL while the fixer worked");
    expect(text).toContain("PASS  verdicts");
    expect(text).toContain("#1 proven, #2 broken, #3 proven");
    expect(text).toContain("Plug test passed.");
    expect(readdirSync(scratch).filter((name) => name.startsWith("alibi-plug-"))).toEqual([]);
  }, 90_000);
});

function ledgerWith(verdicts: [string, string, string], fix: string): Ledger {
  const cases = verdicts.map((verdict, index) => ({ caseId: `pr-${index + 1}`, pr: index + 1, pass: 0, verdict, fix: { state: index === 1 ? fix : "none" }, tamper: [] }));
  return { cases } as unknown as Ledger;
}

function byName(checks: Check[], name: string): Check | undefined {
  return checks.find((item) => item.name === name);
}

describe("the two modes", () => {
  it("give the stand-in 85 seconds and a kill at once, and the real Tirion 25 minutes and a 10 second wait", () => {
    const paths = buildPaths("mode-run", { ALIBI_HOME: tempDir(), ALIBI_RUNS_DIR: tempDir() });
    expect(planFor(false, "/state", paths)).toMatchObject({ standIn: true, limitMs: 85_000, graceMs: 0 });
    expect(planFor(true, "/state", paths)).toMatchObject({ standIn: false, limitMs: 25 * 60_000, graceMs: 10_000 });
  });

  it("demand every verdict from the stand-in", () => {
    const wrong = verdictChecks(ledgerWith(["unproven", "broken", "proven"], "ready"), true);
    expect(byName(wrong, "verdicts")?.ok).toBe(false);
    const right = verdictChecks(ledgerWith(["proven", "broken", "proven"], "ready"), true);
    expect(byName(right, "verdicts")?.ok).toBe(true);
    expect(byName(right, "the weakened test was flagged on #3")?.ok).toBe(false);
  });

  it("demand only that #2 is broken and its fix ready from the real Tirion, and print the rest", () => {
    const mixed = verdictChecks(ledgerWith(["unproven", "broken", "unproven"], "ready"), false);
    expect(mixed.every((item) => item.ok)).toBe(true);
    expect(byName(mixed, "verdicts")?.actual).toBe("#1 unproven, #2 broken, #3 unproven");
    const notBroken = verdictChecks(ledgerWith(["proven", "proven", "proven"], "ready"), false);
    expect(byName(notBroken, "verdicts")?.ok).toBe(false);
    const notFixed = verdictChecks(ledgerWith(["proven", "broken", "proven"], "draft"), false);
    expect(byName(notFixed, "the broken case's fix")?.ok).toBe(false);
  });
});

describe("progress", () => {
  it("lists each finished step once, after the last one seen", () => {
    const log = new Log({ file: join(tempDir(), "log.jsonl"), quiet: true });
    const entries = [
      log.append("STEP", "docket frozen with 3 merged pull requests", { step: "docket" }),
      log.append("STEP", "witness -> next", { case: "pr-1", step: "witness" }),
      log.append("WORKER_START", "tirion ask job x"),
      log.append("STEP", "weigh -> meaning", { case: "pr-1", step: "weigh" }),
    ];
    expect(finishedSteps(entries, -1).map((entry) => entry.message)).toEqual(["witness -> next", "weigh -> meaning"]);
    expect(finishedSteps(entries, entries[1]?.seq ?? 0).map((entry) => entry.message)).toEqual(["weigh -> meaning"]);
    expect(finishedSteps(entries, entries[3]?.seq ?? 0)).toEqual([]);
  });
});

describe("killShift", () => {
  function setup(job: string, graceMs: number, limitMs: number) {
    const root = tempDir();
    const paths = buildPaths("kill-run", { ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs") });
    const child = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { stdio: "ignore" });
    trackPid(child.pid);
    mkdirSync(dirname(paths.lock), { recursive: true });
    writeFileSync(paths.lock, JSON.stringify({ pid: child.pid }));
    new Log({ file: paths.logJsonl, quiet: true }).append("WORKER_START", `tirion build job ${job}`, { data: { job } });
    const plan = { ...planFor(true, root, paths), graceMs, limitMs };
    const gone = new Promise<string | null>((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    return { child, plan, gone };
  }

  it("waits the grace time after the fixer's job starts, then kills the shift", async () => {
    const { child, plan, gone } = setup("fix-pr-2", 400, 20_000);
    const started = Date.now();
    expect(await killShift(plan, child, started)).toBe(child.pid);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(await gone).toBe("SIGKILL");
  });

  it("kills at once when the plan has no grace time", async () => {
    const { child, plan, gone } = setup("fix-pr-2", 0, 20_000);
    const started = Date.now();
    expect(await killShift(plan, child, started)).toBe(child.pid);
    expect(Date.now() - started).toBeLessThan(350);
    expect(await gone).toBe("SIGKILL");
  });

  it("leaves the shift alone while no fixer job has started", async () => {
    const { child, plan } = setup("blind-pr-2", 0, 300);
    expect(await killShift(plan, child, Date.now())).toBeNull();
    expect(child.exitCode).toBeNull();
    child.kill("SIGKILL");
  });
});
