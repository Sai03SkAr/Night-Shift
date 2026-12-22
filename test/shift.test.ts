import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeJsonAtomic } from "../src/lib/files.ts";
import { takeLock } from "../src/lib/lock.ts";
import { buildPaths } from "../src/lib/paths.ts";
import type { RunFile } from "../src/ledger.ts";
import { DEFAULT_MAX_USD, maxUsd, openCases, parseShiftArgs, runShift } from "../src/shift.ts";
import { tempDir } from "./helpers.ts";

function paths(root: string) {
  return buildPaths("run1", { ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs") });
}

const RUN: RunFile = { id: "run1", target: "/nowhere", sonarKey: null, hours: 1, crashAfterMinutes: 0, limit: null, once: true, startedAt: "2026-12-22T21:00:00.000Z", endsAt: "2026-12-22T22:00:00.000Z", finishedAt: null, standIn: true, commit: "x", canaryHash: "" };

describe("the shift's arguments and limits", () => {
  it("needs a run id", () => {
    expect(parseShiftArgs(["--run-id", "abc"])).toEqual({ runId: "abc" });
    expect(() => parseShiftArgs([])).toThrow("usage");
    expect(() => parseShiftArgs(["--run-id"])).toThrow("usage");
  });

  it("reads the budget from ALIBI_MAX_USD and defaults to 40", () => {
    expect(maxUsd({})).toBe(DEFAULT_MAX_USD);
    expect(maxUsd({ ALIBI_MAX_USD: "12.5" })).toBe(12.5);
    expect(maxUsd({ ALIBI_MAX_USD: "nonsense" })).toBe(DEFAULT_MAX_USD);
    expect(maxUsd({ ALIBI_MAX_USD: "-3" })).toBe(DEFAULT_MAX_USD);
  });
});

describe("open cases", () => {
  it("are the ones with a checkpoint and no result", () => {
    const p = paths(tempDir());
    writeJsonAtomic(p.checkpoint("pr-1"), {});
    writeJsonAtomic(p.result("pr-1"), {});
    writeJsonAtomic(p.checkpoint("pr-2"), {});
    mkdirSync(p.caseDir("pr-3"), { recursive: true });
    expect(openCases(p)).toEqual(["pr-2"]);
    expect(openCases(paths(tempDir()))).toEqual([]);
  });

  it("ignore a folder whose name is not a case id", () => {
    const p = paths(tempDir());
    writeJsonAtomic(p.checkpoint("notes"), {});
    writeJsonAtomic(p.checkpoint("pr-5"), {});
    expect(openCases(p)).toEqual(["pr-5"]);
  });
});

describe("runShift", () => {
  it("refuses to run without run.json", async () => {
    const root = tempDir();
    await expect(runShift(["--run-id", "run1"], { ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs") })).rejects.toThrow("run.json");
  });

  it("gives up with code 3 when another live shift holds the lock", async () => {
    const root = tempDir();
    const env = { ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs") };
    const p = paths(root);
    writeJsonAtomic(p.runJson, RUN);
    const held = await takeLock(p.lock);
    try {
      expect(await runShift(["--run-id", "run1"], env)).toBe(3);
    } finally {
      held.release();
    }
  });
});
