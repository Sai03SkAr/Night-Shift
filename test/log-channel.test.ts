import { spawn } from "node:child_process";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { readLog } from "../src/ledger.ts";
import { LockedLog, relayLogs, shiftLogger } from "../src/lib/log-channel.ts";
import { Log, verifyLog } from "../src/lib/log.ts";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { tempDir } from "./helpers.ts";

const CHILD = fileURLToPath(new URL("./fixtures/append-child.ts", import.meta.url));

function append(file: string, name: string, count: number): Promise<number | null> {
  const child = spawn(process.execPath, [CHILD, file, name, String(count)], { stdio: "inherit" });
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

describe("the shift's log when it runs alone", () => {
  it("lets several processes append to one chain without breaking it or losing a line", async () => {
    const file = join(tempDir(), "log.jsonl");
    const codes = await Promise.all([append(file, "a", 25), append(file, "b", 25), append(file, "c", 25)]);
    expect(codes).toEqual([0, 0, 0]);
    expect(verifyLog(file)).toMatchObject({ ok: true, lines: 75 });
    const messages = readLog(file).map((entry) => entry.message);
    for (const name of ["a", "b", "c"]) expect(messages.filter((message) => message.startsWith(`${name} `))).toHaveLength(25);
  });

  it("appends to a log the parent already started, continuing its chain", () => {
    const file = join(tempDir(), "log.jsonl");
    new Log({ file, quiet: true }).append("RUN_START", "parent");
    shiftLogger({ file, quiet: true }).append("SHIFT_START", "child");
    expect(verifyLog(file)).toMatchObject({ ok: true, lines: 2 });
  });

  it("takes over a lock left behind by a process that died", () => {
    const file = join(tempDir(), "log.jsonl");
    const log = new LockedLog({ file, quiet: true });
    log.append("STEP", "first");
    expect(readLog(file)).toHaveLength(1);
  });
});

// A process that deletes the file after a while, like a holder that finishes its append.
function releaseLater(file: string, ms: number): Promise<number | null> {
  const script = `setTimeout(() => require("node:fs").rmSync(${JSON.stringify(file)}, { force: true }), ${ms})`;
  const child = spawn(process.execPath, ["-e", script], { stdio: "inherit" });
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

describe("the lock around the log", () => {
  it("waits for a fresh lock held by another process and then appends", async () => {
    const file = join(tempDir(), "log.jsonl");
    const lock = `${file}.lock`;
    writeFileSync(lock, "");
    const released = releaseLater(lock, 200);
    const started = Date.now();
    const entry = new LockedLog({ file, quiet: true }).append("STEP", "after the wait");
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(entry.message).toBe("after the wait");
    expect(readLog(file).map((line) => line.message)).toEqual(["after the wait"]);
    expect(existsSync(lock)).toBe(false);
    expect(await released).toBe(0);
  });

  it("breaks a stale lock left by a process that died", () => {
    const file = join(tempDir(), "log.jsonl");
    const lock = `${file}.lock`;
    writeFileSync(lock, "");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    new LockedLog({ file, quiet: true }).append("STEP", "after the stale lock");
    expect(readLog(file).map((line) => line.message)).toEqual(["after the stale lock"]);
    expect(existsSync(lock)).toBe(false);
  });

  it("gives up with a clear error when the lock never frees, and leaves the other holder's lock alone", () => {
    const file = join(tempDir(), "log.jsonl");
    const lock = `${file}.lock`;
    writeFileSync(lock, "");
    const log = new LockedLog({ file, quiet: true }, { waitMs: 1, staleMs: 60_000, tries: 5 });
    expect(() => log.append("STEP", "never written")).toThrow(`could not lock the log ${file}`);
    expect(readLog(file)).toEqual([]);
    expect(existsSync(lock)).toBe(true);
  });
});

// The shift is a forked child in production; a test process has a channel only when the runner gave it one, so both parts are set here.
function withChannel(send: (message: unknown) => boolean, run: () => void): void {
  const connected = Object.getOwnPropertyDescriptor(process, "connected");
  const sender = Object.getOwnPropertyDescriptor(process, "send");
  Object.defineProperty(process, "connected", { value: true, configurable: true, writable: true });
  Object.defineProperty(process, "send", { value: send, configurable: true, writable: true });
  try {
    run();
  } finally {
    if (connected === undefined) Reflect.deleteProperty(process, "connected");
    else Object.defineProperty(process, "connected", connected);
    if (sender === undefined) Reflect.deleteProperty(process, "send");
    else Object.defineProperty(process, "send", sender);
  }
}

describe("the shift's log through the parent's channel", () => {
  it("sends the event to the parent and writes nothing itself", () => {
    const file = join(tempDir(), "log.jsonl");
    const sent: unknown[] = [];
    let entry: ReturnType<ReturnType<typeof shiftLogger>["append"]> | undefined;
    withChannel((message) => {
      sent.push(message);
      return true;
    }, () => {
      entry = shiftLogger({ file, quiet: true }, true).append("STEP", "through the parent", { step: "x" });
    });
    expect(sent).toEqual([{ type: "alibi-log", event: "STEP", message: "through the parent", fields: { step: "x" } }]);
    expect(entry).toMatchObject({ seq: -1, message: "through the parent", step: "x" });
    expect(readLog(file)).toEqual([]);
  });

  it("writes the line itself when the channel closed between the check and the send", () => {
    const file = join(tempDir(), "log.jsonl");
    let entry: ReturnType<ReturnType<typeof shiftLogger>["append"]> | undefined;
    withChannel(() => {
      throw new Error("channel closed");
    }, () => {
      entry = shiftLogger({ file, quiet: true }, true).append("STEP", "own line");
    });
    expect(entry?.seq).toBe(0);
    expect(readLog(file).map((line) => line.message)).toEqual(["own line"]);
    expect(verifyLog(file)).toMatchObject({ ok: true, lines: 1 });
  });

  it("writes the line itself when the parent has gone away", () => {
    const file = join(tempDir(), "log.jsonl");
    const send = vi.fn(() => true);
    withChannel(send, () => {
      Object.defineProperty(process, "connected", { value: false, configurable: true, writable: true });
      shiftLogger({ file, quiet: true }, true).append("STEP", "orphan");
    });
    expect(send).not.toHaveBeenCalled();
    expect(readLog(file).map((line) => line.message)).toEqual(["orphan"]);
  });
});

describe("relayLogs", () => {
  it("appends the shift's log messages to the parent's log and ignores other messages", () => {
    const appended: { event: string; message: string; fields: unknown }[] = [];
    const log = {
      append: (event: string, message: string, fields: unknown) => {
        appended.push({ event, message, fields });
        return { seq: 0 };
      },
    };
    const child = new EventEmitter();
    relayLogs(log as never, child as unknown as ChildProcess);
    child.emit("message", { type: "alibi-log", event: "STEP", message: "hello", fields: { step: "s" } });
    child.emit("message", { type: "alibi-flush" });
    child.emit("message", "text");
    child.emit("message", null);
    expect(appended).toEqual([{ event: "STEP", message: "hello", fields: { step: "s" } }]);
  });
});
