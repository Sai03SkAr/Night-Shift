import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CaseResult } from "../src/types.ts";
import { buildPaths } from "../src/lib/paths.ts";
import { isAlive, tempDir, trackPid, waitFor } from "./helpers.ts";

const CHILD = fileURLToPath(new URL("./fixtures/case-child.ts", import.meta.url));

function start(root: string) {
  const child = spawn(process.execPath, [CHILD, root], { stdio: ["ignore", "pipe", "inherit"] });
  trackPid(child.pid);
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return { child, exited, output: () => out };
}

function count(root: string, name: string): number {
  return readFileSync(join(root, "calls.log"), "utf8").split("\n").filter((line) => line === name).length;
}

describe("a case in a real process that is killed in the middle of the fixer", () => {
  it("resumes from its checkpoint, runs no earlier step again and ends with the right result", async () => {
    const root = tempDir();
    const paths = buildPaths("run1", { ...process.env, ALIBI_HOME: join(root, "home") }, join(root, "repo"));

    const first = start(root);
    expect(await waitFor(() => existsSync(join(root, "hung-once")), 20_000)).toBe(true);
    const pid = first.child.pid ?? 0;
    expect(isAlive(pid)).toBe(true);
    first.child.kill("SIGKILL");
    await first.exited;
    expect(existsSync(paths.result("pr-7"))).toBe(false);
    expect(existsSync(paths.checkpoint("pr-7"))).toBe(true);

    const second = start(root);
    expect(await second.exited).toBe(0);
    const result = JSON.parse(second.output().trim().split("\n").at(-1) ?? "{}") as CaseResult;

    expect(result).toMatchObject({ verdict: "broken", fix: { state: "ready", rounds: 1, gate: "green" } });
    for (const once of ["docket", "prosecutor", "intruder", "witness", "tamper-scout", "judge"]) expect(count(root, once), once).toBe(1);
    expect(count(root, "fixer-1")).toBe(2);
    expect(count(root, "gate:f1")).toBe(1);

    const log = readFileSync(paths.logJsonl, "utf8");
    expect(log).toMatch(/RESUMED[^\n]*next=fixer-1 skipped=docket,[^\n]*weigh,broken/);
    expect(log.match(/CASE_START/g)).toHaveLength(1);
    expect(JSON.parse(readFileSync(paths.result("pr-7"), "utf8"))).toMatchObject({ verdict: "broken" });
  });
});
