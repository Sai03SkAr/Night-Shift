import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { processStart } from "../src/lib/leftovers.ts";
import { LockHeldError, takeLock } from "../src/lib/lock.ts";
import { spawn } from "node:child_process";
import { tempDir } from "./helpers.ts";

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await new Promise((resolve) => child.once("exit", resolve));
  return child.pid ?? 0;
}

describe("the lock", () => {
  it("is taken when free and released afterwards", async () => {
    const file = join(tempDir(), "lock");
    const held = await takeLock(file);
    expect(held.tookOver).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(held.info);
    held.release();
    expect(existsSync(file)).toBe(false);
  });

  it("refuses while a live process with the same start time holds it", async () => {
    const file = join(tempDir(), "lock");
    const first = await takeLock(file);
    await expect(takeLock(file)).rejects.toBeInstanceOf(LockHeldError);
    first.release();
  });

  it("is taken over when the holding process is dead", async () => {
    const file = join(tempDir(), "lock");
    const pid = await deadPid();
    writeFileSync(file, JSON.stringify({ pid, startedAt: "Mon Jan  1 00:00:00 2024" }));
    const held = await takeLock(file);
    expect(held.tookOver).toMatchObject({ pid });
    expect(held.info.pid).toBe(process.pid);
    held.release();
  });

  it("is taken over when the pid is alive but started at another time", async () => {
    const file = join(tempDir(), "lock");
    writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: "Mon Jan  1 00:00:00 1999" }));
    const held = await takeLock(file);
    expect(held.tookOver).toMatchObject({ pid: process.pid, startedAt: "Mon Jan  1 00:00:00 1999" });
    expect(held.info.startedAt).toBe(await processStart(process.pid));
    held.release();
  });

  it("is taken over when the lock file is unreadable", async () => {
    const file = join(tempDir(), "lock");
    writeFileSync(file, "not json");
    const held = await takeLock(file);
    expect(held.tookOver).toBeNull();
    held.release();
  });

  it("does not remove a lock that another shift took after ours", async () => {
    const file = join(tempDir(), "lock");
    const held = await takeLock(file);
    writeFileSync(file, JSON.stringify({ pid: 1, startedAt: "other" }));
    held.release();
    expect(existsSync(file)).toBe(true);
  });
});
