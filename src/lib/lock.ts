import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readJson } from "./files.ts";
import { processStart } from "./leftovers.ts";

export interface LockInfo { pid: number; startedAt: string }
export interface HeldLock { info: LockInfo; tookOver: LockInfo | null; release(): void }

export class LockHeldError extends Error {
  readonly holder: LockInfo;
  constructor(holder: LockInfo) {
    super(`another shift holds the lock (pid ${holder.pid})`);
    this.holder = holder;
  }
}

async function isLive(holder: LockInfo): Promise<boolean> {
  return (await processStart(holder.pid)) === holder.startedAt;
}

function readHolder(file: string): LockInfo | undefined {
  try {
    const found = readJson<LockInfo>(file);
    return found !== undefined && Number.isInteger(found.pid) && typeof found.startedAt === "string" ? found : undefined;
  } catch {
    return undefined;
  }
}

function tryCreate(file: string, info: LockInfo): boolean {
  try {
    writeFileSync(file, JSON.stringify(info), { flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

// A lock whose process is dead, or whose pid now belongs to a process that started at another time, is taken over.
export async function takeLock(file: string): Promise<HeldLock> {
  mkdirSync(dirname(file), { recursive: true });
  const info: LockInfo = { pid: process.pid, startedAt: (await processStart(process.pid)) ?? "unknown" };
  let tookOver: LockInfo | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (tryCreate(file, info)) return { info, tookOver, release: () => release(file, info) };
    const holder = readHolder(file);
    if (holder !== undefined) {
      if (await isLive(holder)) throw new LockHeldError(holder);
      tookOver = holder;
    }
    rmSync(file, { force: true });
  }
  throw new Error(`could not take the lock at ${file}`);
}

function release(file: string, info: LockInfo): void {
  const current = readHolder(file);
  if (current?.pid === info.pid && current.startedAt === info.startedAt) rmSync(file, { force: true });
}
