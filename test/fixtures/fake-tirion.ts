#!/usr/bin/env node
// A stand-in for Tirion that takes its flags. Behaviour comes from the JSON file named by ALIBI_FAKE_PLAN:
// { "steps": [{ "do": "ok" | "fail" | "exit75" | "exit143" | "quota" | "silent" | "hang" | "detach", ... }] }
// Step n of the plan answers call n; the last step repeats. Every call is appended to <plan>.calls.jsonl.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

interface Step { do: string; text?: string; costUsd?: number; style?: "field" | "words"; pidFile?: string; code?: number; noUsage?: boolean }

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};

const planFile = process.env["ALIBI_FAKE_PLAN"];
const plan = planFile === undefined ? { steps: [{ do: "ok" }] } : (JSON.parse(readFileSync(planFile, "utf8")) as { steps: Step[] });
let call = 0;
if (planFile !== undefined) {
  const counter = `${planFile}.count`;
  call = existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
  writeFileSync(counter, String(call + 1));
  appendFileSync(`${planFile}.calls.jsonl`, `${JSON.stringify({ call, argv, env: process.env, cwd: process.cwd(), pid: process.pid })}\n`);
}
const step: Step = plan.steps[Math.min(call, plan.steps.length - 1)] ?? { do: "ok" };
const sessionId = flag("--resume") ?? `sess_fake${call}`;
const cost = Math.round((step.costUsd ?? 0.05) * 1_000_000);
const usage = { estimated_usd_micros: cost, input_tokens: 100, output_tokens: 20 };

function finish(code: number, fields: Record<string, unknown>): never {
  const resultFile = flag("--result-file");
  if (resultFile !== undefined) {
    const status = code === 0 ? "completed" : "failed";
    writeFileSync(resultFile, JSON.stringify({ schema_version: 1, session_id: sessionId, outcome: { status }, exit_code: code, exit_classification: code === 0 ? "success" : "failure", usage: { turn: usage, session: usage }, ...fields }));
  }
  console.log(JSON.stringify({ type: "stream_header", schema_version: 1 }));
  console.log(JSON.stringify({ type: "result", code }));
  process.exit(code);
}

switch (step.do) {
  case "fail":
    finish(1, { error: "the worker failed" });
    break;
  case "error":
    finish(1, { error: step.text ?? "the worker failed" });
    break;
  case "exit75":
    finish(75, { error: "connection reset" });
    break;
  case "exit143":
    console.log(JSON.stringify({ type: "timeout" }));
    process.exit(143);
    break;
  case "quota":
    if (step.style === "words") finish(1, { error: "You are out of quota for today" });
    finish(1, { exit_classification: "quota", outcome: { status: "failed", reason: "quota" }, error: "provider refused" });
    break;
  // An outage: the worker never got an answer, and the message says nothing known.
  case "silent": {
    const none = { estimated_usd_micros: 0, input_tokens: 0, output_tokens: 0 };
    finish(step.code ?? 1, { error: "something went wrong", usage: step.noUsage === true ? undefined : { turn: none, session: none } });
    break;
  }
  case "hang":
    setInterval(() => undefined, 1000);
    break;
  case "detach": {
    const child = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { detached: true, stdio: "ignore" });
    child.unref();
    if (step.pidFile !== undefined) writeFileSync(step.pidFile, String(child.pid));
    finish(0, { final_text: step.text ?? "started a helper" });
    break;
  }
  default:
    finish(0, { final_text: step.text ?? "all good" });
}
