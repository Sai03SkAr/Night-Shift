import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import { Log } from "../src/lib/log.ts";
import { buildPaths } from "../src/lib/paths.ts";
import type { TirionContext, TirionJob } from "../src/lib/tirion.ts";

export const FAKE_TIRION = fileURLToPath(new URL("./fixtures/fake-tirion.ts", import.meta.url));

export interface FakeStep { do: string; text?: string; costUsd?: number; style?: "field" | "words"; pidFile?: string; code?: number; noUsage?: boolean }
export interface FakeCall { call: number; argv: string[]; env: Record<string, string>; cwd: string; pid: number }

const dirs: string[] = [];
const pids: number[] = [];

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "alibi-test-")));
  dirs.push(dir);
  return dir;
}

export function trackPid(pid: number | undefined): void {
  if (pid !== undefined) pids.push(pid);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(check: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

export function harness(steps: FakeStep[], options: { env?: Record<string, string>; nightOver?: (sleeps: number[]) => boolean } = {}) {
  const root = tempDir();
  const planFile = join(root, "plan.json");
  writeFileSync(planFile, JSON.stringify({ steps }));
  const env = { ...process.env, ALIBI_HOME: join(root, "home"), ALIBI_TIRION_BIN: FAKE_TIRION, ALIBI_FAKE_PLAN: planFile, ...options.env };
  const paths = buildPaths("run1", env, join(root, "repo"));
  const log = new Log({ file: paths.logJsonl, md: paths.logMd, quiet: true });
  const sleeps: number[] = [];
  const ctx: TirionContext = {
    paths,
    log,
    env,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    ...(options.nightOver === undefined ? {} : { nightOver: () => options.nightOver?.(sleeps) === true }),
  };
  const job = (id: string, extra: Partial<TirionJob> = {}): TirionJob => ({
    id,
    cwd: paths.room("pr-1", "prosecutor"),
    promptFile: join(root, "prompt.md"),
    mode: "build",
    allowTools: ["read_slice"],
    denyTools: ["shell"],
    timeoutSeconds: 60,
    ...extra,
  });
  const calls = (): FakeCall[] => {
    try {
      return readFileSync(`${planFile}.calls.jsonl`, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as FakeCall);
    } catch {
      return [];
    }
  };
  return { root, paths, log, ctx, job, calls, sleeps, env };
}
