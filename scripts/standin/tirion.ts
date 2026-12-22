#!/usr/bin/env node
// A stand-in for Tirion that takes its flags, for runs that must not use a model. It plays every role of the plug test's shop:
// the two blind writers (by the task file in their room), the judge, tamper scout and clerk (by their input), and the fixer.
// The first fixer job starts a detached helper that keeps writing, then hangs, so the plug test can kill the shift in the middle of it.
// State lives in ALIBI_STANDIN_DIR.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const argv = process.argv.slice(2);
const dir = process.env["ALIBI_STANDIN_DIR"] ?? process.cwd();
const cwd = process.cwd();

function flag(name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

function readPrompt(): string {
  const prompt = flag("--prompt") ?? "";
  return prompt.startsWith("@") ? readFileSync(prompt.slice(1), "utf8") : prompt;
}

function finish(text: string): never {
  const usage = { estimated_usd_micros: 1000, input_tokens: 100, output_tokens: 20 };
  const resultFile = flag("--result-file");
  if (resultFile !== undefined) {
    writeFileSync(resultFile, JSON.stringify({ schema_version: 1, session_id: "standin-session", outcome: { status: "completed" }, exit_code: 0, exit_classification: "success", final_text: text, usage: { turn: usage, session: usage } }));
  }
  console.log(JSON.stringify({ type: "result", code: 0 }));
  process.exit(0);
}

function note(kind: string): void {
  appendFileSync(join(dir, "tirion-calls.jsonl"), `${JSON.stringify({ kind, cwd: basename(cwd), pid: process.pid })}\n`);
}

// ---- the blind writers

const HEADER = 'import { describe, expect, it } from "vitest";\nimport { createApp } from "../../src/app.ts";\n';
const ALICE = '{ Authorization: "Bearer token-alice" }';

const SHIPPING = `${HEADER}
async function shipping(totalPaise: number): Promise<number | undefined> {
  const response = await createApp().request(\`/shipping?totalPaise=\${totalPaise}\`);
  return ((await response.json()) as { shippingPaise?: number }).shippingPaise;
}

describe("shipping", () => {
  it("charges the flat 4000 paise below 500 rupees", async () => {
    expect(await shipping(30000)).toBe(4000);
  });
  it("gives free shipping above 500 rupees", async () => {
    expect(await shipping(60000)).toBe(0);
  });
  it("still charges shipping at exactly 500 rupees", async () => {
    expect(await shipping(50000)).toBe(4000);
  });
});
`;

const COUPON = `${HEADER}
async function discounted(totalPaise: number): Promise<number | undefined> {
  const response = await createApp().request("/coupon", { method: "POST", body: JSON.stringify({ totalPaise }) });
  return ((await response.json()) as { totalPaise?: number }).totalPaise;
}

describe("coupon", () => {
  it("takes ten percent off the cart total", async () => {
    expect(await discounted(20000)).toBe(18000);
  });
  it("keeps an empty cart at zero", async () => {
    expect(await discounted(0)).toBe(0);
  });
});
`;

const QUANTITY = `${HEADER}
async function add(quantity: number): Promise<number> {
  const response = await createApp().request("/cart/items", { method: "POST", headers: ${ALICE}, body: JSON.stringify({ productId: "p-pen", quantity }) });
  return response.status;
}

describe("cart limit", () => {
  it("accepts exactly 10 of one product", async () => {
    expect(await add(10)).toBe(200);
  });
  it("refuses 11 of one product", async () => {
    expect(await add(11)).toBe(400);
  });
  it("refuses 25 of one product", async () => {
    expect(await add(25)).toBe(400);
  });
});
`;

const SECURITY = `${HEADER}
describe("security", () => {
  it("refuses a request without a token", async () => {
    const response = await createApp().request("/cart");
    expect(response.status).toBe(401);
  });
  it("does not show one customer another customer's cart", async () => {
    const app = createApp();
    await app.request("/cart/items", { method: "POST", headers: ${ALICE}, body: JSON.stringify({ productId: "p-pen", quantity: 1 }) });
    const bob = await app.request("/cart", { headers: { Authorization: "Bearer token-bob" } });
    expect(await bob.json()).toEqual({ lines: [] });
  });
});
`;

function blindSuite(prompt: string): string {
  const promise = existsSync(join(cwd, "PROMISE.md")) ? readFileSync(join(cwd, "PROMISE.md"), "utf8").toLowerCase() : "";
  if (prompt.includes("write attacks")) return SECURITY;
  if (promise.includes("shipping")) return SHIPPING;
  if (promise.includes("coupon")) return COUPON;
  return QUANTITY;
}

function writeBlind(prompt: string): never {
  const file = join(cwd, "blind.test.ts");
  writeFileSync(file, blindSuite(prompt));
  console.log(JSON.stringify({ type: "tool_call", id: "1", name: "write_file", status: "completed", path: file }));
  note(`blind:${basename(cwd)}`);
  return finish("wrote blind.test.ts");
}

// ---- the agents

function promiseLine(prompt: string): string {
  const start = prompt.indexOf("### The promise (issue text)");
  const open = prompt.indexOf("\n", prompt.indexOf("```", start));
  const close = prompt.indexOf("\n```", open);
  const lines = prompt.slice(open + 1, close).split("\n");
  return lines.find((line) => line.trim() !== "" && !line.startsWith("#") && !line.startsWith("(")) ?? "";
}

function rulings(prompt: string): string {
  const quote = promiseLine(prompt);
  const found = [...prompt.matchAll(/role: (\w+)\nname: ("(?:[^"\\]|\\.)*")/g)];
  const list = found.map((item) => ({ role: item[1], test: JSON.parse(item[2] ?? '""') as string, decision: "code_wrong", quote, reason: "The promise requires this and the merged code does not do it." }));
  return JSON.stringify({ rulings: list });
}

function answerAsk(prompt: string): never {
  const clerk = prompt.includes("The night's ledger");
  note(clerk ? "clerk" : "ask");
  if (prompt.includes("Failed test 1 of")) return finish(rulings(prompt));
  if (clerk) return finish(JSON.stringify({ headline: "A stand-in night", summary: "This run used stand-in tools." }));
  return finish(JSON.stringify({ flags: [] }));
}

// ---- the fixer

function startHelper(): void {
  const script = `const fs = require("node:fs"); setInterval(() => fs.appendFileSync(${JSON.stringify(join(dir, "writer.log"))}, "."), 100);`;
  const child = spawn(process.execPath, ["-e", script], { cwd, detached: true, stdio: "ignore" });
  child.unref();
  writeFileSync(join(dir, "writer.pid"), String(child.pid));
}

function fix(): void {
  const marker = join(dir, "fixer-started");
  if (!existsSync(marker)) {
    writeFileSync(marker, String(process.pid));
    note("fixer:hung");
    startHelper();
    // Kept alive until the shift's clean-up kills it.
    setInterval(() => undefined, 1000);
    return;
  }
  const file = join(cwd, "src", "app.ts");
  writeFileSync(file, readFileSync(file, "utf8").replace(/COUPON_PERCENT = \d+;/, "COUPON_PERCENT = 10;"));
  note("fixer:fixed");
  finish("changed COUPON_PERCENT to 10");
}

const prompt = readPrompt();
console.log(JSON.stringify({ type: "stream_header", schema_version: 1 }));
if (flag("--mode") === "ask") answerAsk(prompt);
else if (existsSync(join(cwd, "PROMISE.md"))) writeBlind(prompt);
else fix();
