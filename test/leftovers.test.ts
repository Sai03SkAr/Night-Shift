import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { killRecordedWorker, processStart, sweepByFolder } from "../src/lib/leftovers.ts";
import type { WorkerRecord } from "../src/lib/leftovers.ts";
import { Log } from "../src/lib/log.ts";
import { runWrapper } from "../src/lib/tirion-wrapper.ts";
import { FAKE_TIRION, harness, isAlive, tempDir, trackPid, waitFor } from "./helpers.ts";

const WRAPPER = fileURLToPath(new URL("../src/lib/tirion-wrapper.ts", import.meta.url));

function sleeper(cwd: string) {
  mkdirSync(cwd, { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { cwd, stdio: "ignore" });
  trackPid(child.pid);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  return { pid: child.pid ?? 0, exited };
}

describe("processStart", () => {
  it("returns the start time of a live process and undefined for a missing one", async () => {
    expect(await processStart(process.pid)).toMatch(/\d{4}$/);
    expect(await processStart(2_000_000_000)).toBeUndefined();
  });
});

describe("sweep by working folder", () => {
  // The real case: the shift was SIGKILLed, so Omega never cleaned up and the worker's child outlives the worker.
  // The wrapper is started directly, without Omega, so nothing but the sweep can remove the child.
  it("kills a detached child that outlived its worker, found by its folder, and spares an unrelated process", async () => {
    const h = harness([{ do: "ok" }]);
    const pidFile = join(h.root, "child.pid");
    const plan = join(h.root, "plan.json");
    writeFileSync(plan, JSON.stringify({ steps: [{ do: "detach", pidFile }] }));
    const room = h.paths.room("pr-1", "prosecutor");
    mkdirSync(room, { recursive: true });
    const wrapper = spawn(process.execPath, [WRAPPER, "--worker-file", h.paths.workerJson, "--transcript", join(h.root, "t.jsonl"), "--cwd", room, "--", FAKE_TIRION, "--result-file", join(h.root, "result.json")], {
      env: { ...process.env, ALIBI_FAKE_PLAN: plan },
      stdio: "ignore",
    });
    trackPid(wrapper.pid);
    const code = await new Promise<number | null>((resolve) => wrapper.once("exit", (exit) => resolve(exit)));
    expect(code).toBe(0);

    const leftover = Number(readFileSync(pidFile, "utf8"));
    trackPid(leftover);
    expect(isAlive(leftover)).toBe(true);
    const unrelated = sleeper(join(h.root, "elsewhere"));

    const report = await sweepByFolder([h.paths.rooms], h.log);

    expect(report.lsofMissing).toBe(false);
    expect(report.killed.map((entry) => entry.pid)).toEqual([leftover]);
    expect(await waitFor(() => !isAlive(leftover))).toBe(true);
    expect(isAlive(unrelated.pid)).toBe(true);
    expect(readFileSync(h.paths.logJsonl, "utf8")).toContain("LEFTOVER_KILLED");
  });

  it("never kills its own process, even when its folder is inside a root", async () => {
    const root = tempDir();
    const inside = join(root, "rooms", "pr-1-x");
    mkdirSync(inside, { recursive: true });
    const before = process.cwd();
    const other = sleeper(inside);
    process.chdir(inside);
    try {
      const report = await sweepByFolder([join(root, "rooms")]);
      expect(report.killed.map((entry) => entry.pid)).toEqual([other.pid]);
      await other.exited;
      expect(isAlive(process.pid)).toBe(true);
    } finally {
      process.chdir(before);
    }
  });

  it("leaves processes alone whose folder merely shares a name prefix with a root", async () => {
    const root = tempDir();
    const sibling = sleeper(join(root, "rooms-extra"));
    mkdirSync(join(root, "rooms"), { recursive: true });
    const report = await sweepByFolder([join(root, "rooms")]);
    expect(report.killed).toEqual([]);
    expect(isAlive(sibling.pid)).toBe(true);
  });
});

describe("the recorded worker", () => {
  async function startWrapper(root: string) {
    const workerFile = join(root, "worker.json");
    const plan = join(root, "hang.json");
    writeFileSync(plan, JSON.stringify({ steps: [{ do: "hang" }] }));
    const wrapper = spawn(process.execPath, [WRAPPER, "--worker-file", workerFile, "--transcript", join(root, "t.jsonl"), "--cwd", root, "--", FAKE_TIRION], {
      env: { ...process.env, ALIBI_FAKE_PLAN: plan },
      stdio: "ignore",
    });
    trackPid(wrapper.pid);
    const exited = new Promise<number | null>((resolve) => wrapper.once("exit", (code) => resolve(code)));
    expect(await waitFor(() => existsOrNot(workerFile))).toBe(true);
    const record = JSON.parse(readFileSync(workerFile, "utf8")) as WorkerRecord;
    trackPid(record.pid);
    return { workerFile, record, exited };
  }

  function existsOrNot(file: string): boolean {
    try {
      return readFileSync(file, "utf8") !== "";
    } catch {
      return false;
    }
  }

  it("is killed with its group when its start time matches", async () => {
    const root = tempDir();
    const { workerFile, record, exited } = await startWrapper(root);
    expect(isAlive(record.pid)).toBe(true);
    const log = new Log({ file: join(root, "log.jsonl"), quiet: true });

    expect(await killRecordedWorker(workerFile, log)).toBe(true);

    expect(await waitFor(() => !isAlive(record.pid))).toBe(true);
    await exited;
  });

  it("is not killed when the pid now belongs to a process that started at another time", async () => {
    const root = tempDir();
    const innocent = sleeper(root);
    const file = join(root, "worker.json");
    writeFileSync(file, JSON.stringify({ pid: innocent.pid, startedAt: "Mon Jan  1 00:00:00 1999", cwd: root }));
    expect(await killRecordedWorker(file)).toBe(false);
    expect(isAlive(innocent.pid)).toBe(true);
  });

  it("is not killed when it is this process, or when there is no record or a nonsense pid", async () => {
    const root = tempDir();
    const file = join(root, "worker.json");
    expect(await killRecordedWorker(file)).toBe(false);
    writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: await processStart(process.pid), cwd: root }));
    expect(await killRecordedWorker(file)).toBe(false);
    writeFileSync(file, JSON.stringify({ pid: 1, startedAt: await processStart(1), cwd: root }));
    expect(await killRecordedWorker(file)).toBe(false);
    expect(isAlive(process.pid)).toBe(true);
  });

  it("is not an error when the recorded process is already gone", async () => {
    const root = tempDir();
    const file = join(root, "worker.json");
    writeFileSync(file, JSON.stringify({ pid: 2_000_000_000, startedAt: "x", cwd: root }));
    expect(await killRecordedWorker(file)).toBe(false);
  });
});

describe("the wrapper", () => {
  it("rejects unknown or incomplete arguments", async () => {
    await expect(runWrapper(["--bogus", "1"])).rejects.toThrow("unexpected");
    await expect(runWrapper(["--worker-file", "a", "--transcript", "b", "--cwd", "c"])).rejects.toThrow("usage");
  });

  // A slow `ps` holds the start-time lookup open until after the worker has ended.
  it("keeps the output and exit code of a worker that ends during the start-time lookup", async () => {
    const root = tempDir();
    writeFileSync(join(root, "ps"), '#!/bin/sh\nsleep 0.3\nexec /bin/ps "$@"\n', { mode: 0o755 });
    const workerFile = join(root, "w.json");
    const transcript = join(root, "t");
    const worker = [process.execPath, "-e", "console.log('last words'); process.exitCode = 75"];
    const wrapper = spawn(process.execPath, [WRAPPER, "--worker-file", workerFile, "--transcript", transcript, "--cwd", root, "--", ...worker], {
      env: { ...process.env, PATH: `${root}${delimiter}${process.env["PATH"] ?? ""}` },
      stdio: "ignore",
    });
    trackPid(wrapper.pid);
    const code = await new Promise<number | null>((resolve) => wrapper.once("exit", (exit) => resolve(exit)));
    expect(code).toBe(75);
    expect(readFileSync(transcript, "utf8")).toBe("last words\n");
    expect(JSON.parse(readFileSync(workerFile, "utf8"))).toMatchObject({ cwd: root });
  });

  it("reports 127 when the program cannot be started", async () => {
    const root = tempDir();
    const code = await runWrapper(["--worker-file", join(root, "w.json"), "--transcript", join(root, "t"), "--cwd", join(root, "missing"), "--", "alibi-none"]);
    expect(code).toBe(127);
  });
});
