import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readLog } from "../src/ledger.ts";
import { LockedLog, shiftLogger } from "../src/lib/log-channel.ts";
import { Log, verifyLog } from "../src/lib/log.ts";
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
