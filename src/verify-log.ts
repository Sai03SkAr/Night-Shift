import { statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyLog } from "./lib/log.ts";

function logFile(target: string): string {
  try {
    return statSync(target).isDirectory() ? join(target, "log.jsonl") : target;
  } catch {
    return target;
  }
}

export function main(argv: string[], out: (line: string) => void = console.log): number {
  const target = argv[0];
  if (target === undefined) {
    out("usage: npm run verify-log -- runs/<id>");
    return 2;
  }
  const result = verifyLog(logFile(target));
  out(result.ok ? `log ok: ${result.lines} lines, chain intact` : `log BROKEN: ${result.error ?? "unknown"}`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
