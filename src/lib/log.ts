import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { isMissing, sha256 } from "./files.ts";
import { redact } from "./paths.ts";

export type LogEvent =
  | "RUN_START" | "SHIFT_START" | "RESUMED" | "CASE_START" | "STEP" | "RECEIPT_USED" | "WORKER_START"
  | "WORKER_END" | "QUOTA_WAIT" | "LEFTOVER_KILLED" | "ROOM_LEAK" | "VERDICT" | "GATE" | "PR_READY"
  | "SHIFT_DIED" | "PLANNED_CRASH" | "HEARTBEAT" | "BUDGET" | "RUN_END";

export interface LogFields { case?: string; step?: string; data?: Record<string, unknown> }
export interface LogEntry extends LogFields { seq: number; at: string; event: LogEvent; message: string; prev: string; hash: string }
export interface Logger { append(event: LogEvent, message: string, fields?: LogFields): LogEntry }
export interface LogOptions { file: string; md?: string; quiet?: boolean; echo?: (line: string) => void; now?: () => Date }
export interface VerifyResult { ok: boolean; lines: number; error: string | null }

const GENESIS = "0".repeat(64);

function hashOf(entry: Omit<LogEntry, "hash">): string {
  return sha256(JSON.stringify(entry));
}

function parseLine(line: string): LogEntry | undefined {
  try {
    const entry = JSON.parse(line) as LogEntry;
    const { hash, ...rest } = entry;
    return typeof hash === "string" && hashOf(rest) === hash ? entry : undefined;
  } catch {
    return undefined;
  }
}

// Chain state only; a doctored line is left for verifyLog to report.
function lastState(line: string): Pick<LogEntry, "seq" | "hash"> | undefined {
  try {
    const { seq, hash } = JSON.parse(line) as LogEntry;
    return typeof seq === "number" && typeof hash === "string" ? { seq, hash } : undefined;
  } catch {
    return undefined;
  }
}

function appendDurable(file: string, text: string): void {
  const fd = openSync(file, "a");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function formatMd(entry: LogEntry): string {
  const where = [entry.case, entry.step].filter((part) => part !== undefined).join(" ");
  return `- ${entry.at} **${entry.event}**${where === "" ? "" : ` ${where}`} ${entry.message}\n`;
}

export class Log implements Logger {
  private seq = 0;
  private prev = GENESIS;
  private readonly options: LogOptions;

  constructor(options: LogOptions) {
    this.options = options;
    mkdirSync(dirname(options.file), { recursive: true });
    const cut = this.recover();
    if (cut !== null) this.append("STEP", "cut off a torn last log line", { step: "log-recovery", data: { bytesRemoved: cut } });
  }

  // Resume the chain from the last whole line; a broken last line is cut off. Returns the bytes removed.
  private recover(): number | null {
    let text: string;
    try {
      text = readFileSync(this.options.file, "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    // Every line is written whole with its newline, so text after the last newline is a torn write.
    const whole = text.slice(0, text.lastIndexOf("\n") + 1);
    const torn = Buffer.byteLength(text) - Buffer.byteLength(whole);
    if (torn > 0) truncateSync(this.options.file, Buffer.byteLength(whole));
    const last = whole.split("\n").filter((line) => line !== "").at(-1);
    const entry = last === undefined ? undefined : lastState(last);
    if (entry !== undefined) {
      this.seq = entry.seq + 1;
      this.prev = entry.hash;
    }
    return torn > 0 ? torn : null;
  }

  append(event: LogEvent, message: string, fields: LogFields = {}): LogEntry {
    const draft: Omit<LogEntry, "hash"> = {
      seq: this.seq,
      at: (this.options.now?.() ?? new Date()).toISOString(),
      event,
      ...(fields.case === undefined ? {} : { case: fields.case }),
      ...(fields.step === undefined ? {} : { step: fields.step }),
      message,
      ...(fields.data === undefined ? {} : { data: fields.data }),
      prev: this.prev,
    };
    const clean = JSON.parse(redact(JSON.stringify(draft))) as Omit<LogEntry, "hash">;
    const entry: LogEntry = { ...clean, hash: hashOf(clean) };
    appendDurable(this.options.file, `${JSON.stringify(entry)}\n`);
    if (this.options.md !== undefined) {
      mkdirSync(dirname(this.options.md), { recursive: true });
      appendFileSync(this.options.md, formatMd(entry));
    }
    this.seq += 1;
    this.prev = entry.hash;
    if (this.options.quiet !== true) (this.options.echo ?? console.log)(`[${entry.event}] ${entry.message}`);
    return entry;
  }
}

export function verifyLog(file: string): VerifyResult {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return { ok: false, lines: 0, error: `no such log: ${file}` };
    throw error;
  }
  const lines = text.split("\n").filter((line) => line !== "");
  let prev = GENESIS;
  for (const [index, line] of lines.entries()) {
    const entry = parseLine(line);
    const problem = entry === undefined ? "is not a whole entry or its hash does not match" : checkLink(entry, index, prev);
    if (problem !== null) return { ok: false, lines: lines.length, error: `line ${index + 1} ${problem}` };
    prev = entry?.hash ?? prev;
  }
  return { ok: true, lines: lines.length, error: null };
}

function checkLink(entry: LogEntry, index: number, prev: string): string | null {
  if (entry.seq !== index) return `has seq ${entry.seq}, expected ${index}`;
  if (entry.prev !== prev) return "does not continue the previous line";
  return null;
}
