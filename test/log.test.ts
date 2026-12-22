import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Log, verifyLog } from "../src/lib/log.ts";
import { main } from "../src/verify-log.ts";
import { tempDir } from "./helpers.ts";

function fresh() {
  const dir = tempDir();
  const file = join(dir, "run", "log.jsonl");
  const md = join(dir, "run", "log.md");
  return { dir, file, md };
}

describe("the hash-chained log", () => {
  it("links every line to the one before and verifies", () => {
    const { file, md } = fresh();
    const log = new Log({ file, md, quiet: true });
    log.append("RUN_START", "start");
    log.append("STEP", "one", { case: "pr-1", step: "docket", data: { n: 1 } });
    log.append("RUN_END", "end");
    expect(verifyLog(file)).toEqual({ ok: true, lines: 3, error: null });
    expect(readFileSync(md, "utf8")).toContain("**STEP** pr-1 docket one");
  });

  it("echoes to the console unless told to be quiet", () => {
    const { file } = fresh();
    const lines: string[] = [];
    new Log({ file, echo: (line) => lines.push(line) }).append("HEARTBEAT", "alive");
    expect(lines).toEqual(["[HEARTBEAT] alive"]);
  });

  it("continues the chain after a restart", () => {
    const { file } = fresh();
    new Log({ file, quiet: true }).append("RUN_START", "a");
    const again = new Log({ file, quiet: true }).append("RESUMED", "b");
    expect(again.seq).toBe(1);
    expect(verifyLog(file).ok).toBe(true);
  });

  it("cuts off a torn last line, says so, and keeps the chain valid", () => {
    const { file } = fresh();
    const log = new Log({ file, quiet: true });
    log.append("RUN_START", "a");
    log.append("STEP", "b");
    const whole = readFileSync(file, "utf8");
    appendFileSync(file, '{"seq":2,"at":"2026-01-01T00:00:00.000Z","event":"STEP","mess');
    expect(verifyLog(file).ok).toBe(false);

    const reopened = new Log({ file, quiet: true });
    const text = readFileSync(file, "utf8");
    expect(text.startsWith(whole)).toBe(true);
    expect(text).not.toContain('"mess\n');
    expect(verifyLog(file)).toMatchObject({ ok: true, lines: 3 });
    const last = JSON.parse(text.trim().split("\n").at(-1) ?? "{}") as { message: string; seq: number };
    expect(last.message).toContain("torn");
    expect(last.seq).toBe(2);
    expect(reopened.append("STEP", "after").seq).toBe(3);
    expect(verifyLog(file).ok).toBe(true);
  });

  it("detects an edited line", () => {
    const { file } = fresh();
    const log = new Log({ file, quiet: true });
    log.append("RUN_START", "a");
    log.append("VERDICT", "pr-1 is proven");
    log.append("RUN_END", "z");
    writeFileSync(file, readFileSync(file, "utf8").replace("pr-1 is proven", "pr-1 is broken"));
    const result = verifyLog(file);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("line 2");
  });

  it("detects a deleted line and a re-hashed line", () => {
    const { file } = fresh();
    const log = new Log({ file, quiet: true });
    for (const word of ["a", "b", "c"]) log.append("STEP", word);
    const lines = readFileSync(file, "utf8").trim().split("\n");

    writeFileSync(file, `${[lines[0], lines[2]].join("\n")}\n`);
    expect(verifyLog(file).error).toContain("line 2");

    const forged = JSON.parse(lines[1] ?? "{}") as Record<string, unknown>;
    forged["message"] = "forged";
    const { hash: _old, ...rest } = forged;
    void _old;
    const rehashed = { ...rest, hash: "0".repeat(64) };
    writeFileSync(file, `${[lines[0], JSON.stringify(rehashed), lines[2]].join("\n")}\n`);
    expect(verifyLog(file).ok).toBe(false);
  });

  it("reports a missing log", () => {
    const { file } = fresh();
    expect(verifyLog(file)).toMatchObject({ ok: false, error: expect.stringContaining("no such log") });
  });

  it("keeps home paths and tokens out of everything it writes", () => {
    const { file, md } = fresh();
    const log = new Log({ file, md, quiet: true });
    log.append("STEP", `cloned to ${homedir()}/.alibi/x with ghp_${"a".repeat(36)}`, { data: { key: `sk-ant-${"b".repeat(30)}` } });
    for (const text of [readFileSync(file, "utf8"), readFileSync(md, "utf8")]) {
      expect(text).not.toContain(homedir());
      expect(text).not.toContain("ghp_");
      expect(text).not.toContain("sk-ant");
    }
    expect(verifyLog(file).ok).toBe(true);
  });
});

describe("verify-log command", () => {
  it("prints usage, ok and broken with matching exit codes", () => {
    const { dir, file } = fresh();
    const out: string[] = [];
    expect(main([], (line) => out.push(line))).toBe(2);

    new Log({ file, quiet: true }).append("RUN_START", "a");
    expect(main([join(dir, "run")], (line) => out.push(line))).toBe(0);
    expect(out.at(-1)).toContain("chain intact");

    writeFileSync(file, readFileSync(file, "utf8").replace("RUN_START", "RUN_END"));
    expect(main([file], (line) => out.push(line))).toBe(1);
    expect(out.at(-1)).toContain("BROKEN");

    expect(main([join(dir, "missing")], (line) => out.push(line))).toBe(1);
  });
});
