import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, mkdirSync } from "node:fs";
import { constants } from "node:os";
import { dirname } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "./files.ts";
import { processStart } from "./leftovers.ts";
import type { WorkerRecord } from "./leftovers.ts";

export interface WrapperArgs { workerFile: string; transcript: string; cwd: string; command: string[] }

const FLAGS = ["--worker-file", "--transcript", "--cwd"] as const;

export function parseWrapperArgs(argv: string[]): WrapperArgs {
  const values = new Map<string, string>();
  let index = 0;
  while (index < argv.length && argv[index] !== "--") {
    const flag = argv[index] ?? "";
    const value = argv[index + 1];
    if (!FLAGS.some((known) => known === flag) || value === undefined) throw new Error(`unexpected wrapper argument: ${flag}`);
    values.set(flag, value);
    index += 2;
  }
  const command = argv.slice(index + 1);
  const [workerFile, transcript, cwd] = FLAGS.map((flag) => values.get(flag));
  if (workerFile === undefined || transcript === undefined || cwd === undefined || command.length === 0) {
    throw new Error("usage: tirion-wrapper --worker-file F --transcript F --cwd D -- command [args]");
  }
  return { workerFile, transcript, cwd, command };
}

// Starts the worker in its own process group, records who it is, streams its output to the transcript and forwards its exit code.
export async function runWrapper(argv: string[]): Promise<number> {
  const { workerFile, transcript, cwd, command } = parseWrapperArgs(argv);
  const [program = "", ...args] = command;
  mkdirSync(dirname(transcript), { recursive: true });
  const child = spawn(program, args, { cwd, detached: true, stdio: ["ignore", "pipe", "inherit"], env: process.env });
  const pid = child.pid;
  if (pid === undefined) {
    const [error] = (await once(child, "error")) as [Error];
    process.stderr.write(`could not start ${program}: ${error.message}\n`);
    return 127;
  }
  // Before any await: Node drops unread output of a child that has ended, and "close" is emitted only once.
  const out = createWriteStream(transcript, { flags: "a" });
  child.stdout.pipe(out);
  const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  const record: WorkerRecord = { pid, startedAt: (await processStart(pid)) ?? "gone", cwd };
  writeJsonAtomic(workerFile, record);
  const forward = (signal: NodeJS.Signals) => () => {
    try {
      process.kill(-pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  process.once("SIGTERM", forward("SIGTERM"));
  process.once("SIGINT", forward("SIGINT"));
  const [code, signal] = await closed;
  await finished(out);
  return code ?? 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runWrapper(process.argv.slice(2));
}
