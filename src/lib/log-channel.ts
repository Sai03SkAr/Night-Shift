import type { ChildProcess } from "node:child_process";
import { closeSync, openSync, rmSync, statSync } from "node:fs";
import { Log } from "./log.ts";
import type { LogEntry, LogEvent, LogFields, Logger } from "./log.ts";

// The parent owns the log file. The shift sends it events over the IPC channel, and appends under a short lock only when it runs alone.
interface LogMessage { type: "alibi-log"; event: LogEvent; message: string; fields: LogFields }

const LOCK_WAIT_MS = 10;
const LOCK_STALE_MS = 10_000;
const LOCK_TRIES = 1000;

function isLogMessage(value: unknown): value is LogMessage {
  return typeof value === "object" && value !== null && "type" in value && value.type === "alibi-log" && "event" in value && "message" in value;
}

export function relayLogs(log: Logger, child: ChildProcess): void {
  child.on("message", (value: unknown) => {
    if (isLogMessage(value)) log.append(value.event, value.message, value.fields);
  });
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function tryLock(lock: string): boolean {
  try {
    closeSync(openSync(lock, "wx"));
    return true;
  } catch {
    return false;
  }
}

function breakStaleLock(lock: string): void {
  try {
    if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
  } catch {
    // The holder just released it.
  }
}

// Appends from several processes, one at a time. Each append reads the chain's end again, so no process holds a stale one.
export class LockedLog implements Logger {
  private readonly options: ConstructorParameters<typeof Log>[0];

  constructor(options: ConstructorParameters<typeof Log>[0]) {
    this.options = options;
  }

  append(event: LogEvent, message: string, fields: LogFields = {}): LogEntry {
    const lock = `${this.options.file}.lock`;
    for (let attempt = 0; attempt < LOCK_TRIES; attempt++) {
      if (tryLock(lock)) {
        try {
          return new Log(this.options).append(event, message, fields);
        } finally {
          rmSync(lock, { force: true });
        }
      }
      breakStaleLock(lock);
      pause(LOCK_WAIT_MS);
    }
    throw new Error(`could not lock the log ${this.options.file}`);
  }
}

// What the shift logs with: the parent's channel when it was started with one, the locked file otherwise (also when the parent has gone away).
export function shiftLogger(options: ConstructorParameters<typeof Log>[0], viaParent = false): Logger {
  const alone = new LockedLog({ ...options, quiet: options.quiet ?? false });
  return {
    append(event, message, fields = {}) {
      if (viaParent && process.connected && process.send !== undefined) {
        try {
          process.send({ type: "alibi-log", event, message, fields } satisfies LogMessage);
          return { seq: -1, at: (options.now?.() ?? new Date()).toISOString(), event, message, prev: "", hash: "", ...fields };
        } catch {
          // The channel closed between the check and the send: write the line ourselves.
        }
      }
      return alone.append(event, message, fields);
    },
  };
}
