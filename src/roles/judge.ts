import type { AgentSpec } from "@future-agi/omega-core";
import { DATA_NOTICE, asText, closingParen, fenced, isRecord, parseModelJson, promptText } from "../lib/model-json.ts";
import { quoteFound } from "../lib/quotes.ts";
import type { BlindSuite, CaseFile, Ruling, TestOutcome } from "../types.ts";

const DECISIONS: Ruling["decision"][] = ["code_wrong", "test_wrong", "unclear"];
const MAX_MESSAGE_CHARS = 3000;
const MAX_CODE_CHARS = 8000;
const CALL_START = /\b(?:it|test)(?:\.[a-zA-Z]+)*\(\s*(["'`])/g;

// The source of the `it(...)` or `test(...)` call with this title, or null when it cannot be found.
export function testSource(code: string, name: string): string | null {
  const last = name.split(" > ").at(-1)?.trim() ?? name;
  for (const match of code.matchAll(CALL_START)) {
    const titleStart = match.index + match[0].length;
    const titleEnd = code.indexOf(match[1] ?? "", titleStart);
    const title = titleEnd < 0 ? "" : code.slice(titleStart, titleEnd);
    if (title !== name && title !== last) continue;
    const end = closingParen(code, code.indexOf("(", match.index));
    const lineStart = code.lastIndexOf("\n", match.index) + 1;
    return code.slice(lineStart, end < 0 ? code.length : end + 1);
  }
  return null;
}

function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n[cut after ${limit} characters]` : text;
}

export function judgeAgent(model: string): AgentSpec {
  return { id: "judge", name: "Judge", instructions: promptText("judge"), model, tools: [] };
}

function failedTest(position: number, total: number, outcome: TestOutcome, suites: BlindSuite[]): string {
  const suite = suites.find((item) => item.role === outcome.role);
  const code = suite === undefined ? null : (testSource(suite.code, outcome.name) ?? suite.code);
  return [
    `## Failed test ${position} of ${total}`,
    `role: ${outcome.role}`,
    `name: ${JSON.stringify(outcome.name)}`,
    fenced("Test code", cut(code ?? "(the test code is not available)", MAX_CODE_CHARS), "ts"),
    fenced("Failure message", cut(outcome.message, MAX_MESSAGE_CHARS)),
  ].join("\n");
}

// The judge never receives source code: only the promise, the two documents and the failed tests.
export function judgeInput(file: CaseFile, suites: BlindSuite[], failed: TestOutcome[]): string {
  return [
    DATA_NOTICE,
    fenced("The promise (issue text)", file.promise),
    fenced("API.md (behaviour before the change)", file.apiDoc),
    fenced("SECURITY.md", file.securityDoc),
    ...failed.map((outcome, index) => failedTest(index + 1, failed.length, outcome, suites)),
    'Reply with JSON only: {"rulings": [...]} with exactly one ruling per failed test.',
  ].join("\n\n");
}

function rulingList(data: unknown): unknown[] {
  const list = isRecord(data) ? data["rulings"] : data;
  if (!Array.isArray(list)) throw new Error("the judge answer has no list of rulings");
  return list as unknown[];
}

function isFor(item: unknown, outcome: TestOutcome): item is Record<string, unknown> {
  if (!isRecord(item) || asText(item["test"]).trim() !== outcome.name) return false;
  const role = asText(item["role"]);
  return role === "" || role === outcome.role;
}

function rule(outcome: TestOutcome, item: Record<string, unknown> | undefined, sources: string[]): Ruling {
  if (item === undefined) {
    return { role: outcome.role, test: outcome.name, decision: "unclear", quote: "", reason: "the judge gave no ruling for this test", quoteFound: false };
  }
  const asked = DECISIONS.find((name) => name === item["decision"]) ?? "unclear";
  const quote = asText(item["quote"]);
  const reason = asText(item["reason"]);
  const found = quoteFound(quote, sources);
  // The promise usually says nothing about what a wrong test assumed, so only the reason is required there.
  const stands = found || (asked === "test_wrong" && reason.trim() !== "");
  const note = asked !== "unclear" && !stands ? " (the quote is not in the promise, API.md or SECURITY.md, so the ruling counts as unclear)" : "";
  return { role: outcome.role, test: outcome.name, decision: stands ? asked : "unclear", quote, reason: `${reason}${note}`, quoteFound: found };
}

// One ruling per failed test, in the order given. Missing rulings and unquoted ones become `unclear`.
export function parseRulings(text: string, file: CaseFile, failed: TestOutcome[]): Ruling[] {
  const list = rulingList(parseModelJson(text));
  const sources = [file.promise, file.apiDoc, file.securityDoc];
  return failed.map((outcome) => rule(outcome, list.find((item) => isFor(item, outcome)) as Record<string, unknown> | undefined, sources));
}
