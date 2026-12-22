import type { AgentSpec } from "@future-agi/omega-core";
import { DATA_NOTICE, asText, fenced, isRecord, parseModelJson, promptText } from "../lib/model-json.ts";
import { allowedNumbers, figuresOf, hoursText, plural } from "../report/figures.ts";
import type { ClerkWords, Ledger } from "../types.ts";

const MAX_HEADLINE_WORDS = 12;
const MAX_SUMMARY_WORDS = 60;
const NUMBER = /\d+(?:\.\d+)?/g;

export function clerkAgent(model: string): AgentSpec {
  return { id: "clerk", name: "Clerk", instructions: promptText("clerk"), model, tools: [] };
}

// Counts only. Titles and reasons come from pull requests and models, so the Clerk never sees them.
export function clerkInput(ledger: Ledger): string {
  const figures = figuresOf(ledger);
  const facts = {
    target: ledger.run.target,
    standIn: ledger.run.standIn,
    pullRequestsQuestioned: figures.questioned,
    needYou: figures.needCount,
    verdicts: figures.counts,
    tampered: figures.tampered,
    fixesReady: figures.fixesReady,
    hoursRun: Number(hoursText(figures.hours)),
    restarts: ledger.restarts.length,
    quotaWaitMinutes: figures.quotaWaitMinutes,
    costUsd: figures.costUsd,
    pullRequests: figures.views.map((view) => ({ pr: view.pr, verdict: view.verdict, tampered: view.tamper.length > 0, fix: view.main.fix.state })),
  };
  return [DATA_NOTICE, fenced("The night's ledger", JSON.stringify(facts, null, 2), "json"), 'Reply with JSON only: {"headline": "...", "summary": "..."}'].join("\n\n");
}

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word !== "");
}

function oneLine(text: string): string {
  return words(text).join(" ");
}

// Why these words may not be printed, or null when they may.
export function wordsProblem(candidate: ClerkWords, ledger: Ledger): string | null {
  const { headline, summary } = candidate;
  if (typeof headline !== "string" || typeof summary !== "string") return "the headline or summary is not text";
  if (words(headline).length === 0 || words(summary).length === 0) return "the headline or summary is empty";
  if (words(headline).length > MAX_HEADLINE_WORDS) return `the headline is longer than ${MAX_HEADLINE_WORDS} words`;
  if (words(summary).length > MAX_SUMMARY_WORDS) return `the summary is longer than ${MAX_SUMMARY_WORDS} words`;
  const allowed = allowedNumbers(ledger);
  const stray = `${headline} ${summary}`.match(NUMBER)?.find((found) => !allowed.has(found));
  return stray === undefined ? null : `the number ${stray} is not in the ledger`;
}

export function fallbackWords(ledger: Ledger): ClerkWords {
  const figures = figuresOf(ledger);
  if (figures.questioned === 0) {
    return { headline: "A quiet night: no pull requests to question", summary: `Alibi ran for ${hoursText(figures.hours)} hours and found nothing to question.` };
  }
  const { counts } = figures;
  const verb = figures.needCount === 1 ? "needs" : "need";
  const headline = figures.needCount === 0 ? "Nothing needs you this morning" : `${plural(figures.needCount, "pull request")} ${verb} you this morning`;
  const tail = figures.tampered > 0 ? ` ${figures.tampered} showed signs of tampered tests.` : "";
  const summary = `Alibi questioned ${plural(figures.questioned, "pull request")} in ${hoursText(figures.hours)} hours: ${counts.proven} proven, ${counts.broken} broken, ${counts.disputed} disputed, ${counts.unproven} unproven.${tail} Fixes ready for review: ${figures.fixesReady}.`;
  return { headline, summary };
}

// The Clerk's words when they pass, otherwise the built-in sentence.
export function checkedWords(candidate: ClerkWords, ledger: Ledger): ClerkWords {
  if (wordsProblem(candidate, ledger) !== null) return fallbackWords(ledger);
  return { headline: oneLine(candidate.headline), summary: oneLine(candidate.summary) };
}

export interface ClerkOutcome { words: ClerkWords; problem: string | null }

// `reply` is the Clerk's raw answer, or null when it did not answer. The words are the Clerk's when they pass; otherwise they are the
// built-in sentence and `problem` says why. Never throws.
export function clerkOutcome(reply: string | null, ledger: Ledger): ClerkOutcome {
  const fallback = (problem: string): ClerkOutcome => ({ words: fallbackWords(ledger), problem });
  if (reply === null) return fallback("the Clerk gave no answer");
  let data: unknown;
  try {
    data = parseModelJson(reply);
  } catch (error) {
    return fallback(error instanceof Error ? error.message : "the answer holds no JSON");
  }
  if (!isRecord(data)) return fallback("the answer is not a JSON object");
  const candidate = { headline: asText(data["headline"]), summary: asText(data["summary"]) };
  return { words: checkedWords(candidate, ledger), problem: wordsProblem(candidate, ledger) };
}

export function clerkWords(reply: string | null, ledger: Ledger): ClerkWords {
  return clerkOutcome(reply, ledger).words;
}
