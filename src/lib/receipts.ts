import { join } from "node:path";
import { canonicalJson, readJson, sha256, writeJsonAtomic } from "./files.ts";

interface Receipt<T> { step: string; inputHash: string; at: string; output: T }

// A step that already has a receipt for the same input returns it instead of running again.
export async function withReceipt<T>(
  dir: string,
  step: string,
  input: unknown,
  action: () => Promise<T>,
  onReused?: (file: string) => void,
): Promise<T> {
  const inputHash = sha256(canonicalJson(input));
  const file = join(dir, `${step.replaceAll(/[^\w.-]/g, "_")}.${inputHash}.json`);
  const existing = readJson<Receipt<T>>(file);
  if (existing !== undefined) {
    onReused?.(file);
    return existing.output;
  }
  const output = await action();
  const receipt: Receipt<T> = { step, inputHash, at: new Date().toISOString(), output };
  writeJsonAtomic(file, receipt);
  return output;
}
