import { readdirSync, readlinkSync, realpathSync } from "node:fs";
import { sep } from "node:path";
import { EXIT_NOT_FOUND, run } from "./exec.ts";
import { readJson } from "./files.ts";
import type { Logger } from "./log.ts";

export interface WorkerRecord { pid: number; startedAt: string; cwd: string }
export interface KillReport { pid: number; cwd: string }
export interface SweepReport { killed: KillReport[]; lsofMissing: boolean }

// The start time is fixed to the C locale so every caller sees the same text for the same process.
const PS_ENV = { ...process.env, LC_ALL: "C" };

export async function processStart(pid: number): Promise<string | undefined> {
  const result = await run("ps", ["-o", "lstart=", "-p", String(pid)], { env: PS_ENV, timeoutMs: 10_000 });
  const text = result.stdout.trim();
  return result.code === 0 && text !== "" ? text : undefined;
}

interface Protected { pids: Set<number>; groups: Set<number> }

// This process, every ancestor, and this process's own group: nothing a clean-up may touch.
async function protectedSet(): Promise<Protected> {
  const pids = new Set<number>([process.pid, process.ppid]);
  const groups = new Set<number>();
  const result = await run("ps", ["-axo", "pid=,ppid=,pgid="], { env: PS_ENV, timeoutMs: 10_000 });
  const rows = new Map<number, { ppid: number; pgid: number }>();
  for (const line of result.stdout.split("\n")) {
    const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number);
    if (pid !== undefined && ppid !== undefined && pgid !== undefined && !Number.isNaN(pid)) rows.set(pid, { ppid, pgid });
  }
  let current = rows.get(process.pid);
  if (current !== undefined) groups.add(current.pgid);
  for (let hops = 0; current !== undefined && current.ppid > 1 && hops < 64; hops++) {
    pids.add(current.ppid);
    current = rows.get(current.ppid);
    if (current !== undefined) groups.add(current.pgid);
  }
  return { pids, groups };
}

function kill(target: number): boolean {
  try {
    process.kill(target, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

export async function killRecordedWorker(workerFile: string, log?: Logger): Promise<boolean> {
  const record = readJson<WorkerRecord>(workerFile);
  if (record === undefined || !Number.isInteger(record.pid) || record.pid <= 1) return false;
  if ((await processStart(record.pid)) !== record.startedAt) return false;
  const guard = await protectedSet();
  if (guard.pids.has(record.pid) || guard.groups.has(record.pid)) return false;
  const killed = kill(-record.pid) || kill(record.pid);
  if (killed) log?.append("LEFTOVER_KILLED", `killed recorded worker ${record.pid}`, { data: { pid: record.pid, cwd: record.cwd, how: "worker.json" } });
  return killed;
}

function parseCwds(output: string): KillReport[] {
  const found: KillReport[] = [];
  let pid: number | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== undefined && Number.isInteger(pid)) found.push({ pid, cwd: line.slice(1) });
  }
  return found;
}

// lsof reports real paths, so a root given through a symlink (macOS /var) is matched by both names.
function withRealPaths(roots: string[]): string[] {
  const all = new Set<string>(roots);
  for (const root of roots) {
    const real = realOrUndefined(root);
    if (real !== undefined) all.add(real);
  }
  return [...all];
}

function realOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function isInside(path: string, roots: string[]): boolean {
  return roots.some((root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep));
}

function readCwd(pid: number): string | undefined {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

// Linux machines often have no lsof; the kernel lists the same links under /proc. Processes we may not read are skipped.
function procCwds(): KillReport[] {
  const found: KillReport[] = [];
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    const cwd = Number.isInteger(pid) ? readCwd(pid) : undefined;
    if (cwd !== undefined) found.push({ pid, cwd });
  }
  return found;
}

// Undefined when there is no way to list working folders on this machine.
async function listCwds(): Promise<KillReport[] | undefined> {
  if (process.platform === "linux") return procCwds();
  const lsof = await run("lsof", ["-a", "-d", "cwd", "-Fpn"], { timeoutMs: 60_000 });
  return lsof.code === EXIT_NOT_FOUND ? undefined : parseCwds(lsof.stdout);
}

// Finds processes whose working folder is inside a root, such as a shell command Tirion started in its own group.
export async function sweepByFolder(roots: string[], log?: Logger): Promise<SweepReport> {
  const candidates = await listCwds();
  if (candidates === undefined) {
    log?.append("LEFTOVER_KILLED", "lsof is not installed, so no sweep by working folder was done", { data: { swept: false } });
    return { killed: [], lsofMissing: true };
  }
  const guard = await protectedSet();
  const scope = withRealPaths(roots);
  const killed: KillReport[] = [];
  for (const candidate of candidates) {
    if (guard.pids.has(candidate.pid) || guard.groups.has(candidate.pid) || !isInside(candidate.cwd, scope)) continue;
    if (!kill(candidate.pid)) continue;
    killed.push(candidate);
    log?.append("LEFTOVER_KILLED", `killed leftover ${candidate.pid}`, { data: { pid: candidate.pid, cwd: candidate.cwd, how: "folder" } });
  }
  return { killed, lsofMissing: false };
}
