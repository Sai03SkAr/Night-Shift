import { execFile } from "node:child_process";

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  input?: string;
}
export interface RunResult { code: number; stdout: string; stderr: string }

export const EXIT_NOT_FOUND = 127;
export const EXIT_TIMEOUT = 124;

export function run(file: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: 50 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        resolve({ code: exitCode(error), stdout, stderr: error && typeof error.code !== "number" ? `${stderr}${error.message}` : stderr });
      },
    );
    // Always closed, so a child that reads stdin sees the end of input instead of waiting forever.
    // A child that exits before reading its input raises EPIPE, and its exit code already tells the caller.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });
}

function exitCode(error: (Error & { code?: unknown; killed?: boolean }) | null): number {
  if (error === null) return 0;
  if (typeof error.code === "number") return error.code;
  if (error.killed === true) return EXIT_TIMEOUT;
  if (error.code === "ENOENT") return EXIT_NOT_FOUND;
  return 1;
}
