import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLog } from "../src/ledger.ts";
import type { RunFile } from "../src/ledger.ts";
import { run } from "../src/lib/exec.ts";
import { readJson, writeJsonAtomic } from "../src/lib/files.ts";
import { processStart } from "../src/lib/leftovers.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { caseIdFor } from "../src/roles/docket.ts";
import { runShift } from "../src/shift.ts";
import type { ShiftTools } from "../src/shift.ts";
import type { CaseResult, DocketEntry, Ledger, Verdict } from "../src/types.ts";
import { isAlive, tempDir, trackPid, waitFor } from "./helpers.ts";

const GH = fileURLToPath(new URL("../scripts/standin/gh.ts", import.meta.url));
const HOUR_MS = 3_600_000;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, input: "" });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// A small repository: the base commit, then one commit per pull request. shas[n] is the merge commit of pull request n.
async function shop(root: string): Promise<{ origin: string; shas: string[] }> {
  const origin = join(root, "origin");
  mkdirSync(origin, { recursive: true });
  await git(origin, "init", "-q", "-b", "main");
  const shas: string[] = [];
  for (const name of ["base", "one", "two", "three"]) {
    writeFileSync(join(origin, `${name}.txt`), `${name}\n`);
    await git(origin, "add", "-A");
    await git(origin, "commit", "-q", "-m", name);
    shas.push(await git(origin, "rev-parse", "HEAD"));
  }
  return { origin, shas };
}

interface Options { merged: number[]; once?: boolean; limit?: number | null; maxUsd?: string; hoursGone?: number }

async function setup(options: Options) {
  const root = tempDir();
  const { origin, shas } = await shop(root);
  const stateDir = join(root, "standin");
  mkdirSync(stateDir, { recursive: true });
  const env = { ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_RUNS_DIR: join(root, "runs"), ALIBI_GH_BIN: GH, ALIBI_STANDIN_DIR: stateDir, ALIBI_MAX_USD: options.maxUsd ?? "" };
  const paths = buildPaths("night1", env);
  const file: RunFile = {
    id: "night1", target: origin, sonarKey: "shop", hours: 10, crashAfterMinutes: 0, limit: options.limit ?? null, once: options.once ?? false,
    startedAt: new Date(Date.now() - (options.hoursGone ?? 0) * HOUR_MS).toISOString(), endsAt: new Date(Date.now() + 10 * HOUR_MS).toISOString(), finishedAt: null, standIn: true, commit: "x", canaryHash: "",
  };
  writeJsonAtomic(paths.runJson, file);
  // What the stand-in `gh` answers when asked for merged pull requests.
  const publish = (numbers: number[]): void => {
    const list = numbers.map((number) => ({ number, title: `PR ${number}`, body: "", mergedAt: `2026-12-2${number}T10:00:00Z`, headRefName: `feature-${number}`, headRefOid: shas[number], mergeCommit: { oid: shas[number] } }));
    writeFileSync(join(stateDir, "merged.json"), JSON.stringify(list));
  };
  publish(options.merged);
  const go = (tools: Partial<ShiftTools>) => runShift(["--run-id", "night1"], env, false, tools);
  return { root, env, paths, stateDir, publish, go };
}

function result(pr: number, pass: number, verdict: Verdict, costUsd = 0.1): CaseResult {
  const at = "2026-12-22T21:00:00.000Z";
  return {
    caseId: caseIdFor(pr, pass), pr, pass, title: `PR ${pr}`, issue: null, verdict, security: false, reason: "", tamper: [], rulings: [], outcomes: [], meaning: null,
    fix: { state: "none", rounds: 0, prUrl: null, gate: null, note: "" }, rooms: { clean: 2, total: 2, deniedAttempts: 0 }, costUsd, startedAt: at, finishedAt: at,
  };
}

type Hook = (caseId: string) => void | Promise<void>;

// Stands in for the whole case: it records which case was asked for and leaves a result on disk, as the real one does.
function fakeCase(calls: string[], verdict: Verdict, costUsd = 0.1, during: Hook = () => undefined): ShiftTools["runCase"] {
  return async (ctx, entry: DocketEntry, pass) => {
    const caseId = caseIdFor(entry.pr, pass);
    calls.push(caseId);
    await during(caseId);
    const done = result(entry.pr, pass, verdict, costUsd);
    writeJsonAtomic(ctx.paths.result(caseId), done);
    return done;
  };
}

const messages = (file: string): string[] => readLog(file).map((entry) => entry.message);

describe("runShift from the lock to a clean finish", () => {
  it("runs every case of the docket in merge order, writes the ledger and frees the lock", async () => {
    const w = await setup({ merged: [1, 2], once: true });
    const before = process.listeners("SIGTERM");
    const calls: string[] = [];
    expect(await w.go({ runCase: fakeCase(calls, "proven") })).toBe(0);
    expect(calls).toEqual(["pr-1", "pr-2"]);
    expect(readJson<DocketEntry[]>(w.paths.docket)?.map((entry) => entry.pr)).toEqual([1, 2]);
    expect(readJson<Ledger>(w.paths.ledger)?.cases.map((item) => item.caseId)).toEqual(["pr-1", "pr-2"]);
    expect(existsSync(join(w.paths.target, ".git"))).toBe(true);
    expect(existsSync(w.paths.lock)).toBe(false);
    expect(process.listeners("SIGTERM")).toEqual(before);
    const entries = readLog(w.paths.logJsonl);
    expect(entries.map((entry) => entry.event)).toContain("SHIFT_START");
    expect(entries.at(-1)).toMatchObject({ event: "STEP", message: "the shift finished cleanly: the first pass is finished" });
  });

  it("resumes an open case first and says what it skips", async () => {
    const w = await setup({ merged: [1, 2], once: true });
    writeJsonAtomic(w.paths.checkpoint("pr-2"), {});
    const calls: string[] = [];
    expect(await w.go({ runCase: fakeCase(calls, "proven") })).toBe(0);
    expect(calls).toEqual(["pr-2", "pr-1"]);
    expect(messages(w.paths.logJsonl)).toContain("open case(s) to resume: pr-2; already finished: none");
  });

  it("skips the cases that already have a result", async () => {
    const w = await setup({ merged: [1, 2], once: true });
    writeJsonAtomic(w.paths.result("pr-1"), result(1, 0, "proven"));
    const calls: string[] = [];
    expect(await w.go({ runCase: fakeCase(calls, "proven") })).toBe(0);
    expect(calls).toEqual(["pr-2"]);
    expect(readJson<Ledger>(w.paths.ledger)?.cases.map((item) => item.caseId)).toEqual(["pr-1", "pr-2"]);
  });
});

describe("pull requests merged after the docket froze", () => {
  it("are added while the shift waits for work, and the frozen docket stays as it was", async () => {
    const w = await setup({ merged: [1], limit: 2 });
    const sleeps: number[] = [];
    const calls: string[] = [];
    const sleep = (ms: number): Promise<void> => {
      sleeps.push(ms);
      w.publish([1, 2]);
      return Promise.resolve();
    };
    expect(await w.go({ runCase: fakeCase(calls, "disputed"), sleep })).toBe(0);
    expect(sleeps).toEqual([300_000]);
    expect(calls).toEqual(["pr-1", "pr-2"]);
    expect(readJson<DocketEntry[]>(w.paths.docket)?.map((entry) => entry.pr)).toEqual([1]);
    expect(readJson<DocketEntry[]>(join(w.paths.run, "added.json"))?.map((entry) => entry.pr)).toEqual([2]);
    expect(readJson<Ledger>(w.paths.ledger)?.docket.map((entry) => entry.pr)).toEqual([1, 2]);
    expect(messages(w.paths.logJsonl)).toContain("1 pull request(s) merged since the docket froze were added: #2");
  });

  it("are added before a proven one is questioned again", async () => {
    const w = await setup({ merged: [1], limit: 2 });
    const calls: string[] = [];
    expect(await w.go({ runCase: fakeCase(calls, "proven", 0.1, (caseId) => (caseId === "pr-1" ? w.publish([1, 2]) : undefined)) })).toBe(0);
    expect(calls).toEqual(["pr-1", "pr-2"]);
  });

  it("are skipped with a note when GitHub cannot be asked, and the night goes on", async () => {
    // Part of the night has gone, so pacing lets the cross-examination start at once.
    const w = await setup({ merged: [1], limit: 2, hoursGone: 1 });
    const calls: string[] = [];
    const spoil = (caseId: string): void => {
      if (caseId === "pr-1") writeFileSync(join(w.stateDir, "merged.json"), "not json");
    };
    expect(await w.go({ runCase: fakeCase(calls, "proven", 0.1, spoil) })).toBe(0);
    expect(calls).toEqual(["pr-1", "pr-1-x1"]);
    expect(messages(w.paths.logJsonl).some((message) => message.startsWith("could not look for new pull requests: "))).toBe(true);
    expect(existsSync(join(w.paths.run, "added.json"))).toBe(false);
  });
});

describe("the budget and the limit", () => {
  it("end the shift cleanly once the money is spent, with a budget entry in the log", async () => {
    const w = await setup({ merged: [1, 2], maxUsd: "1" });
    const calls: string[] = [];
    expect(await w.go({ runCase: fakeCase(calls, "proven", 1.5) })).toBe(0);
    expect(calls).toEqual(["pr-1"]);
    expect(readLog(w.paths.logJsonl).at(-1)).toMatchObject({ event: "BUDGET", message: "the shift finished cleanly: the budget of 1 dollars is used up" });
  });

  it("end the shift cleanly once the limit of cases is reached", async () => {
    const w = await setup({ merged: [1, 2], limit: 1 });
    const calls: string[] = [];
    expect(await w.go({ runCase: fakeCase(calls, "proven") })).toBe(0);
    expect(calls).toEqual(["pr-1"]);
    expect(readLog(w.paths.logJsonl).at(-1)).toMatchObject({ event: "STEP", message: "the shift finished cleanly: the limit of 1 cases is reached" });
  });
});

describe("pacing", () => {
  it("says once why it waits, and again only after a case has run", async () => {
    const w = await setup({ merged: [1], limit: 3, maxUsd: "2" });
    const calls: string[] = [];
    let sleeps = 0;
    const sleep = (): Promise<void> => {
      sleeps += 1;
      if (sleeps === 2) w.publish([1, 2]);
      // Six of the ten hours later the spend of one dollar is on pace again.
      if (sleeps === 3) vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * HOUR_MS);
      return Promise.resolve();
    };
    expect(await w.go({ runCase: fakeCase(calls, "proven", 0.5), sleep })).toBe(0);
    expect(sleeps).toBe(3);
    expect(calls).toEqual(["pr-1", "pr-2", "pr-1-x1"]);
    expect(messages(w.paths.logJsonl).filter((message) => message.startsWith("pacing: "))).toEqual([
      "pacing: $0.50 of $2.00 spent, 0% of the night passed; next cross-examination later",
      "pacing: $1.00 of $2.00 spent, 0% of the night passed; next cross-examination later",
    ]);
  });
});

describe("a stop signal", () => {
  it("kills the recorded worker, frees the lock and exits with 143", async () => {
    const w = await setup({ merged: [1], once: true });
    const before = process.listeners("SIGTERM");
    const exits: { code: number; lockHeld: boolean }[] = [];
    let release = (): void => undefined;
    const exited = new Promise<void>((resolve) => {
      release = resolve;
    });
    const exit = (code: number): void => {
      exits.push({ code, lockHeld: existsSync(w.paths.lock) });
      release();
    };
    let workerPid = 0;
    const calls: string[] = [];
    const inner = fakeCase(calls, "proven");
    const runCase: ShiftTools["runCase"] = async (ctx, entry, pass, options) => {
      const worker = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      worker.unref();
      workerPid = worker.pid ?? 0;
      trackPid(worker.pid);
      writeJsonAtomic(w.paths.workerJson, { pid: workerPid, startedAt: (await processStart(workerPid)) ?? "", cwd: w.root });
      process.listeners("SIGTERM").find((listener) => !before.includes(listener))?.("SIGTERM");
      await exited;
      return inner(ctx, entry, pass, options);
    };
    expect(await w.go({ runCase, exit })).toBe(0);
    expect(exits).toEqual([{ code: 143, lockHeld: false }]);
    expect(workerPid).toBeGreaterThan(1);
    expect(await waitFor(() => !isAlive(workerPid))).toBe(true);
    expect(process.listeners("SIGTERM")).toEqual(before);
  });
});
