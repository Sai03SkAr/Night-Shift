// A real child process that runs one broken case with fake roles. The first time it reaches the fixer it records that it is there and hangs,
// so the test can kill it. Every role call is appended to calls.log, which survives the kill.
// usage: node case-child.ts <root>
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCase } from "../../src/case.ts";
import { ENTRY, QUOTE, green, makeWorld, outcome, ruling, rulingsReply, script } from "../case-world.ts";

const root = process.argv[2] ?? "";
const hangOnce = join(root, "hung-once");
const failing = [
  outcome("prosecutor", "is free over 50 dollars", "fail", "fail", "fail", "expected 0 to be 100"),
  outcome("intruder", "cannot read another order", "pass", "pass", "pass"),
];

const world = makeWorld(root, script({
  outcomes: failing,
  judge: [rulingsReply(ruling("is free over 50 dollars", "code_wrong", QUOTE, "the code charges for shipping"))],
  fixer: [{ ok: true, sha: "f1", branch: "alibi/fix-pr-7", note: "committed", costUsd: 0.5 }],
  gate: [green("f1")],
  before: (name) => {
    appendFileSync(join(root, "calls.log"), `${name}\n`);
    if (name !== "fixer-1" || existsSync(hangOnce)) return undefined;
    writeFileSync(hangOnce, String(process.pid));
    setInterval(() => undefined, 1000);
    return new Promise<void>(() => undefined);
  },
}));

const result = await runCase(world.ctx, ENTRY, 0, { roles: world.roles });
console.log(JSON.stringify(result));
