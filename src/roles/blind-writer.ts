import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { NightContext } from "../context.ts";
import { buildRoom, checkLeaks } from "../lib/blindroom.ts";
import { sha256, writeJsonAtomic } from "../lib/files.ts";
import { withReceipt } from "../lib/receipts.ts";
import { readMarker } from "../lib/target.ts";
import type { BlindRole, BlindSuite, CaseFile } from "../types.ts";

const SUITE_FILE = "blind.test.ts";
const TASK_FILE = "TASK.md";
const ALLOW_TOOLS = ["read_slice", "list_dir", "grep", "glob", "write_file", "apply_patch"];
const DENY_TOOLS = ["shell", "webfetch", "websearch", "delegate", "explore", "memory", "notes_remember"];
const ALLOWED_IMPORTS = new Set(["vitest", "../../src/app.ts"]);
const TIMEOUT_SECONDS = 1200;
const MAX_ATTEMPTS = 2;

const IMPORT_FROM = /^import\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm;
const IMPORT_BARE = /^import\s*['"]([^'"]+)['"]/gm;
const DYNAMIC_LOAD = /\b(?:require|import)\s*\(/;
const TEST_CALL = /\b(?:it|test)(?:\.\w+)*\s*\(/;
const TEST_TITLE = /\b(?:it|test)\s*\(\s*(?:'([^'\n]+)'|"([^"\n]+)"|`([^`\n]+)`)/g;

export function testNames(code: string): string[] {
  return [...code.matchAll(TEST_TITLE)].map((found) => found[1] ?? found[2] ?? found[3] ?? "");
}

function importsOf(code: string): string[] {
  return [...code.matchAll(IMPORT_FROM), ...code.matchAll(IMPORT_BARE)].map((found) => found[1] ?? "");
}

// What is wrong with the file, or null when it can be used.
export function suiteProblem(code: string): string | null {
  if (code.trim() === "") return `${SUITE_FILE} is missing or empty`;
  const foreign = importsOf(code).filter((specifier) => !ALLOWED_IMPORTS.has(specifier));
  if (foreign.length > 0) return `it imports ${foreign.join(", ")}, but only vitest and ../../src/app.ts are allowed`;
  if (DYNAMIC_LOAD.test(code)) return "it uses require() or a dynamic import(), which are not allowed";
  if (!TEST_CALL.test(code)) return "it contains no test: there is no it(...) or test(...) call";
  return null;
}

function readIfThere(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function earlierNotes(earlier: BlindSuite[]): string {
  const lines = earlier.flatMap((suite) => testNames(suite.code).map((name) => `- ${suite.role}: ${name}`));
  return `# Tests already written\n\nThese tests exist already. Do not repeat them.\n\n${lines.join("\n")}\n`;
}

function taskText(repoRoot: string, role: BlindRole, crossExamination: boolean): string {
  const base = readFileSync(join(repoRoot, "prompts", `${role}.md`), "utf8");
  if (!crossExamination) return base;
  return `${base}\n## Cross-examination\n\nEARLIER.md lists the tests already written for this change. Write new tests for boundaries and combinations they do not cover yet. Do not repeat a listed test.\n`;
}

interface Totals { costUsd: number; deniedAttempts: number; leak: string | null; attempts: number; problem: string | null; code: string }

async function runAttempts(ctx: NightContext, file: CaseFile, role: BlindRole, room: string, base: string): Promise<Totals> {
  const marker = readMarker(ctx.target);
  const totals: Totals = { costUsd: 0, deniedAttempts: 0, leak: null, attempts: 0, problem: null, code: "" };
  while (totals.attempts < MAX_ATTEMPTS) {
    totals.attempts += 1;
    const retry = totals.problem === null ? "" : `\n## Fix needed\n\nYour previous ${SUITE_FILE} cannot be used: ${totals.problem}. Fix ${SUITE_FILE} in this folder and finish.\n`;
    writeFileSync(join(room, TASK_FILE), `${base}${retry}`);
    const result = await ctx.tirion({
      id: `${file.caseId}-${role}-${totals.attempts}`,
      cwd: room,
      promptFile: join(room, TASK_FILE),
      mode: "build",
      role,
      allowTools: ALLOW_TOOLS,
      denyTools: DENY_TOOLS,
      timeoutSeconds: TIMEOUT_SECONDS,
    });
    totals.costUsd += result.costUsd;
    const checked = checkLeaks(readIfThere(result.transcriptFile), room, marker);
    totals.deniedAttempts += checked.deniedAttempts;
    if (checked.leak !== null) {
      totals.leak = checked.leak;
      return totals;
    }
    totals.code = readIfThere(join(room, SUITE_FILE));
    totals.problem = result.status === "completed" ? suiteProblem(totals.code) : `the worker ended with status ${result.status} before it finished`;
    if (totals.problem === null) return totals;
  }
  return totals;
}

function recordEvidence(ctx: NightContext, file: CaseFile, role: BlindRole, totals: Totals): void {
  const dir = ctx.paths.evidence(file.caseId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${role}.${SUITE_FILE}`), totals.code);
  const { leak, deniedAttempts, attempts, problem, costUsd } = totals;
  writeJsonAtomic(join(dir, `${role}.room-check.json`), { leak, deniedAttempts, attempts, problem, costUsd });
}

async function produce(ctx: NightContext, file: CaseFile, role: BlindRole, earlier: BlindSuite[]): Promise<BlindSuite & { costUsd: number }> {
  const room = await buildRoom(ctx, file, role);
  if (earlier.length > 0) writeFileSync(join(room, "EARLIER.md"), earlierNotes(earlier));
  const totals = await runAttempts(ctx, file, role, room, taskText(ctx.paths.repoRoot, role, earlier.length > 0));
  recordEvidence(ctx, file, role, totals);
  if (totals.leak !== null) {
    ctx.log.append("ROOM_LEAK", `blind room leaked for ${file.caseId} ${role}: ${totals.leak}`, { case: file.caseId, step: `blind-${role}` });
    return { role, file: `alibi-${role}.test.ts`, sha256: sha256(""), code: "", deniedAttempts: totals.deniedAttempts, leak: totals.leak, costUsd: totals.costUsd };
  }
  if (totals.problem !== null) throw new Error(`unusable worker answer for ${role}: ${totals.problem}`);
  return { role, file: `alibi-${role}.test.ts`, sha256: sha256(totals.code), code: totals.code, deniedAttempts: totals.deniedAttempts, leak: null, costUsd: totals.costUsd };
}

// Tirion writes one test file in a room that holds no source. A restart returns the stored result instead of paying again.
export function writeBlindSuite(ctx: NightContext, file: CaseFile, role: BlindRole, earlier: BlindSuite[]): Promise<BlindSuite & { costUsd: number }> {
  const input = {
    caseId: file.caseId,
    role,
    earlier: earlier.map((suite) => suite.sha256),
    documents: sha256(JSON.stringify([file.promise, file.claim, file.apiDoc, file.securityDoc])),
  };
  const reused = (receipt: string): void => {
    ctx.log.append("RECEIPT_USED", `blind ${role} suite for ${file.caseId} was already written`, { case: file.caseId, step: `blind-${role}`, data: { receipt: basename(receipt) } });
  };
  return withReceipt(ctx.paths.receipts(file.caseId), `blind-${role}`, input, () => produce(ctx, file, role, earlier), reused);
}
