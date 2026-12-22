import { readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/lib/exec.ts";
import { canonicalJson, readJson, sha256, writeJsonAtomic } from "../src/lib/files.ts";
import { alibiHome, buildPaths, folderInside, redact } from "../src/lib/paths.ts";
import { withReceipt } from "../src/lib/receipts.ts";
import { tempDir } from "./helpers.ts";

describe("files", () => {
  it("writes JSON atomically and reads it back", () => {
    const file = join(tempDir(), "a", "b.json");
    writeJsonAtomic(file, { x: 1 });
    writeJsonAtomic(file, { x: 2 });
    expect(readJson<{ x: number }>(file)).toEqual({ x: 2 });
    expect(readdirSync(join(file, ".."))).toEqual(["b.json"]);
  });

  it("returns undefined for a missing file but throws on broken JSON", () => {
    const dir = tempDir();
    expect(readJson(join(dir, "none.json"))).toBeUndefined();
    writeFileSync(join(dir, "bad.json"), "{");
    expect(() => readJson(join(dir, "bad.json"))).toThrow();
  });

  it("hashes with sha256 and ignores key order when canonical", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(canonicalJson({ b: 1, a: { d: 1, c: [2, { z: 1, y: 2 }] } })).toBe(canonicalJson({ a: { c: [2, { y: 2, z: 1 }], d: 1 }, b: 1 }));
  });
});

describe("run", () => {
  it("closes the child's stdin when there is no input, so a child that reads it ends", async () => {
    const script = "let n = 0; process.stdin.on('data', (d) => { n += d.length; }); process.stdin.on('end', () => console.log('ended ' + n));";
    const result = await run(process.execPath, ["-e", script], { timeoutMs: 15_000 });
    expect(result).toMatchObject({ code: 0, stdout: "ended 0\n" });
  });

  it("still passes input when there is some", async () => {
    const script = "let t = ''; process.stdin.on('data', (d) => { t += d; }); process.stdin.on('end', () => console.log(t.toUpperCase()));";
    const result = await run(process.execPath, ["-e", script], { input: "abc", timeoutMs: 15_000 });
    expect(result.stdout).toBe("ABC\n");
  });

  it("resolves when a child exits without reading its input", async () => {
    const result = await run("true", [], { input: "x".repeat(5_000_000) });
    expect(result.code).toBe(0);
  });
});

describe("paths", () => {
  it("builds every location from the run id and environment", () => {
    const paths = buildPaths("r1", { ALIBI_HOME: "/priv" }, "/repo");
    expect(paths.logJsonl).toBe("/repo/runs/r1/log.jsonl");
    expect(paths.result("pr-4-x1")).toBe("/repo/runs/r1/cases/pr-4-x1/result.json");
    expect(paths.room("pr-4", "intruder")).toBe("/priv/r1/rooms/pr-4-intruder");
    expect(paths.tree("pr-4", "fix")).toBe("/priv/r1/trees/pr-4-fix");
    expect(paths.workerJson).toBe("/priv/r1/worker.json");
    expect(paths.lock).toBe("/priv/r1/lock");
    expect(paths.target).toBe("/priv/r1/target");
    expect(paths.transcripts).toBe("/priv/r1/transcripts");
  });

  it.each(["../../x", "/etc/x", ".hid", "", "a".repeat(81)])("refuses the run id %j", (runId) => {
    expect(() => buildPaths(runId, {}, "/repo")).toThrow("invalid run id");
  });

  it.each(["run1", "2026-12-22_night.1", "a".repeat(80)])("accepts the run id %j", (runId) => {
    expect(buildPaths(runId, { ALIBI_HOME: "/priv" }, "/repo").run).toBe(`/repo/runs/${runId}`);
  });

  it("refuses a run folder that leaves its base folder, even to a sibling sharing the base's name as a prefix", () => {
    expect(() => folderInside("/base/runs", "../x")).toThrow("leaves /base/runs");
    expect(() => folderInside("/base/runs", "..")).toThrow("leaves");
    expect(() => folderInside("/base/runs", "../runs-evil/r1")).toThrow("leaves");
  });

  it("resolves an ordinary run folder inside its base folder", () => {
    expect(folderInside("/base/runs", "r1")).toBe("/base/runs/r1");
  });

  it("defaults the private home to ~/.alibi and expands a leading ~", () => {
    expect(alibiHome({})).toBe(join(homedir(), ".alibi"));
    expect(alibiHome({ ALIBI_HOME: "~/x" })).toBe(join(homedir(), "x"));
    expect(alibiHome({ ALIBI_HOME: "~" })).toBe(homedir());
  });

  it("replaces the home folder and masks each token shape", () => {
    const tokens = [
      `ghp_${"A".repeat(36)}`,
      `github_pat_${"B".repeat(40)}`,
      `squ_${"c".repeat(40)}`,
      `sk-proj-${"d".repeat(30)}`,
      `sk-ant-api03-${"e".repeat(30)}`,
      `sk-or-v1-${"f".repeat(30)}`,
    ];
    const out = redact(`at ${homedir()}/x ${tokens.join(" ")} done`);
    expect(out).toBe("at ~/x [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] done");
  });

  it("leaves ordinary text alone", () => {
    expect(redact("skip the sk- prefix, ghp is a word")).toBe("skip the sk- prefix, ghp is a word");
  });
});

describe("receipts", () => {
  it("runs an action once per input and returns the saved output after", async () => {
    const dir = tempDir();
    let runs = 0;
    const reused: string[] = [];
    const action = () => {
      runs += 1;
      return Promise.resolve({ n: runs });
    };
    expect(await withReceipt(dir, "push", { sha: "a", b: 1 }, action)).toEqual({ n: 1 });
    expect(await withReceipt(dir, "push", { b: 1, sha: "a" }, action, (file) => reused.push(file))).toEqual({ n: 1 });
    expect(await withReceipt(dir, "push", { sha: "b", b: 1 }, action)).toEqual({ n: 2 });
    expect(runs).toBe(2);
    expect(reused).toHaveLength(1);
  });

  it("does not save a receipt when the action fails", async () => {
    const dir = tempDir();
    await expect(withReceipt(dir, "s", 1, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await withReceipt(dir, "s", 1, () => Promise.resolve("ok"))).toBe("ok");
  });
});

describe("exec", () => {
  it("returns output, and the code of a failing program without throwing", async () => {
    expect(await run(process.execPath, ["-e", "console.log('hi')"])).toEqual({ code: 0, stdout: "hi\n", stderr: "" });
    const failed = await run(process.execPath, ["-e", "console.error('bad'); process.exit(7)"]);
    expect(failed).toMatchObject({ code: 7, stderr: "bad\n" });
  });

  it("passes input, cwd and env", async () => {
    const dir = tempDir();
    const result = await run(process.execPath, ["-e", "process.stdout.write(require('fs').readFileSync(0,'utf8')+process.cwd()+process.env.X)"], { cwd: dir, env: { X: "!" }, input: "in:" });
    expect(result.stdout).toBe(`in:${dir}!`);
  });

  it("reports a missing program as 127 and a timeout as 124", async () => {
    expect((await run("alibi-no-such-program", [])).code).toBe(127);
    expect((await run(process.execPath, ["-e", "setInterval(()=>{},1000)"], { timeoutMs: 200 })).code).toBe(124);
  });

  it("keeps large output", async () => {
    const result = await run(process.execPath, ["-e", "process.stdout.write('x'.repeat(5_000_000))"]);
    expect(result.stdout).toHaveLength(5_000_000);
  });
});
