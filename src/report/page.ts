import { checkedWords } from "../roles/clerk.ts";
import type { CaseResult, ClerkWords, Ledger, PlantedCase, Ruling, TestOutcome, Verdict } from "../types.ts";
import { VERDICTS, figuresOf, hoursText, keyRows, money, plural, sentence } from "./figures.ts";
import type { Figures, KeyRow, Need, PrView } from "./figures.ts";
import { STYLE, filterRules } from "./style.ts";

const MAX_TEXT = 400;
const TRUSTED_HOSTS = new Set(["github.com", "sonarcloud.io"]);

export function esc(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function clip(text: string, limit = MAX_TEXT): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}...` : flat;
}

// Only https links to GitHub or SonarCloud are ever written into the page.
export function safeUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined) return null;
  try {
    const parsed = new URL(url);
    const trusted = parsed.protocol === "https:" && TRUSTED_HOSTS.has(parsed.hostname) && parsed.username === "" && parsed.password === "";
    return trusted ? parsed.href : null;
  } catch {
    return null;
  }
}

function link(url: string | null | undefined, text: string): string {
  const safe = safeUrl(url);
  return safe === null ? esc(text) : `<a href="${esc(safe)}" rel="noopener noreferrer">${esc(text)}</a>`;
}

const REPO_SHAPE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;

function repoUrl(ledger: Ledger): string | null {
  return REPO_SHAPE.test(ledger.run.target) ? `https://github.com/${ledger.run.target}` : null;
}

function prUrl(ledger: Ledger, pr: number): string | null {
  const repo = repoUrl(ledger);
  return repo === null ? null : `${repo}/pull/${pr}`;
}

function stamp(verdict: Verdict): string {
  return `<span class="stamp ${verdict}">${verdict}</span>`;
}

export function dateOf(ledger: Ledger): string {
  for (const stamped of [ledger.run.finishedAt, ledger.run.startedAt]) {
    const time = Date.parse(stamped);
    if (Number.isFinite(time)) return new Date(time).toISOString().slice(0, 10);
  }
  return "date unknown";
}

function rulingsOf(view: PrView): Ruling[] {
  return view.cases.flatMap((item) => item.rulings);
}

// Both need a location after "at", so that the word in an ordinary sentence is left alone.
const CALL_FRAME = /(?<!\S)at (?:async )?(?:new )?[\w$.<>]+(?: \[as [\w$]+\])? \((?:file:|node:|<path>|<anonymous>|native\)|index \d|eval at |[/~]|[\w./-]+:\d+:\d)/;
const PATH_FRAME = /(?<!\S)at (?:async )?(?:file:\/\/|node:)?(?:<path>|(?=[^\s:()]*[./])[^\s:()]+):\d+:\d+/;

function withoutStack(message: string): string {
  const frames = [CALL_FRAME, PATH_FRAME].map((frame) => message.search(frame)).filter((index) => index >= 0);
  return message.slice(0, Math.min(message.length, ...frames)).trimEnd();
}

function failedMessage(view: PrView, ruling: Ruling | undefined): string {
  const outcomes = view.cases.flatMap((item) => item.outcomes);
  const match = outcomes.find((outcome) => outcome.name === ruling?.test && outcome.role === ruling.role);
  const failed = match ?? outcomes.find((outcome) => outcome.merge === "fail");
  return failed === undefined ? view.main.reason : withoutStack(failed.message);
}

function quotedRuling(view: PrView, decision: Ruling["decision"]): Ruling | undefined {
  return rulingsOf(view).find((ruling) => ruling.decision === decision && ruling.quoteFound && ruling.quote !== "");
}

function quoteBlock(ruling: Ruling | undefined): string {
  if (ruling === undefined) return `<p class="empty">No sentence of the promise was quoted for this case.</p>`;
  return `<blockquote class="quote">${esc(clip(ruling.quote))}</blockquote>`;
}

function fact(label: string, html: string): string {
  return `<dt>${esc(label)}</dt><dd>${html}</dd>`;
}

function gateText(gate: CaseResult["fix"]["gate"]): string {
  if (gate === "green") return "green";
  if (gate === "red") return "red";
  return "no answer from SonarQube";
}

function fixRow(view: PrView, ledger: Ledger, kind: Need["kind"]): string {
  const { fix } = view.main;
  if (kind === "fix_ready") return fact("Fix ready", `${link(fix.prUrl, "Review the fix pull request")}. SonarQube gate: ${esc(gateText(fix.gate))}. ${esc(clip(fix.note))}`);
  if (kind === "needs_person") return fact("Your call", `${esc(clip(fix.note))} ${link(fix.prUrl, "Open the draft pull request")}`);
  return fact("No fix yet", `${esc(clip(fix.note === "" ? `The fixer ended as "${fix.state}".` : fix.note))} ${link(prUrl(ledger, view.pr), "Open the pull request")}`);
}

function brokenFacts(view: PrView, ledger: Ledger, kind: Need["kind"]): string {
  const ruling = quotedRuling(view, "code_wrong");
  return [fact("Promised", quoteBlock(ruling)), fact("What really happens", esc(clip(failedMessage(view, ruling)))), fixRow(view, ledger, kind)].join("");
}

function disputedFacts(view: PrView, ledger: Ledger): string {
  const ruling = quotedRuling(view, "unclear") ?? rulingsOf(view).find((item) => item.decision === "unclear");
  const test = ruling === undefined ? "a blind test" : `"${ruling.test}"`;
  return [
    fact("Promised", quoteBlock(ruling?.quoteFound === true ? ruling : undefined)),
    fact("Reading one: the test", esc(`The test ${test} expects what its author read into the promise.`)),
    fact("Reading two: the code", esc(clip(failedMessage(view, ruling)))),
    fact("The Judge's note", esc(clip(ruling?.reason ?? view.main.reason))),
    fact("Your call", link(prUrl(ledger, view.pr), "Open the pull request")),
  ].join("");
}

function tamperFacts(view: PrView, ledger: Ledger): string {
  const flags = view.tamper.map(
    (flag) => `<li><span class="label">${esc(flag.kind.replaceAll("_", " "))}</span> in <code>${esc(flag.file)}</code>: ${esc(clip(flag.reason))}<pre>${esc(clip(flag.quote, 300))}</pre></li>`,
  );
  return [fact("What the diff shows", `<ul>${flags.join("")}</ul>`), fact("Your call", link(prUrl(ledger, view.pr), "Open the pull request"))].join("");
}

function needFacts(need: Need, ledger: Ledger): string {
  if (need.kind === "disputed") return disputedFacts(need.view, ledger);
  if (need.kind === "tampered") return tamperFacts(need.view, ledger);
  return brokenFacts(need.view, ledger, need.kind);
}

const NEED_TITLES: Record<Need["kind"], string> = {
  fix_ready: "Broken, fix ready for review",
  needs_person: "Fix needs your decision",
  broken: "Broken, no fix",
  disputed: "Disputed",
  tampered: "Tampered tests",
};

function needCard(need: Need, ledger: Ledger): string {
  const { view } = need;
  const badge = need.kind === "tampered" ? `<span class="sticker">tampered</span>` : stamp(view.verdict);
  return `<li class="card"><div class="case-head">${badge}<h3>${esc(NEED_TITLES[need.kind])}: ${link(prUrl(ledger, view.pr), `#${view.pr}`)} ${esc(clip(view.main.title, 120))}</h3></div><dl class="facts">${needFacts(need, ledger)}</dl></li>`;
}

function nothingNeeds(figures: Figures): string {
  const quiet = figures.questioned === 0 ? " No pull requests were questioned." : "";
  return `<p class="empty">Nothing needs you this morning.${quiet}</p>`;
}

function needsSection(figures: Figures, ledger: Ledger): string {
  const body = figures.needs.length === 0 ? nothingNeeds(figures) : `<ul class="needs">${figures.needs.map((need) => needCard(need, ledger)).join("")}</ul>`;
  return `<section aria-labelledby="needs"><h2 id="needs">Needs you</h2>${body}</section>`;
}

function outcomeRow(outcome: TestOutcome): string {
  const cell = (status: string) => `<td class="${esc(status)}">${esc(status)}</td>`;
  const message = outcome.message === "" ? "" : `<pre>${esc(outcome.message)}</pre>`;
  return `<tr><td>${esc(clip(outcome.name, 160))}${message}</td><td>${esc(outcome.role)}</td>${cell(outcome.parent)}${cell(outcome.merge)}${cell(outcome.main)}</tr>`;
}

function testsTable(outcomes: TestOutcome[]): string {
  if (outcomes.length === 0) return `<p class="empty">No test results were recorded.</p>`;
  const failed = outcomes.filter((outcome) => outcome.merge === "fail").length;
  const head = `<tr><th scope="col">Test</th><th scope="col">Written by</th><th scope="col">Parent</th><th scope="col">Merge</th><th scope="col">Main</th></tr>`;
  return `<details><summary>${plural(outcomes.length, "test")}, ${failed} failed on the merge commit</summary><div class="tablewrap"><table><caption class="label">Results by commit</caption><thead>${head}</thead><tbody>${outcomes.map(outcomeRow).join("")}</tbody></table></div></details>`;
}

const SAFE_ID = /^[\w.-]{1,80}$/;
const SHA_SHAPE = /^[0-9a-f]{7,40}$/;

function reproduceCommand(view: PrView, ledger: Ledger): string {
  const roles = [...new Set(view.cases.flatMap((item) => item.outcomes.map((outcome) => outcome.role)))];
  if (roles.length === 0) return "";
  const sha = ledger.docket.find((entry) => entry.pr === view.pr)?.mergeSha ?? "";
  const checkout = SHA_SHAPE.test(sha) ? `git checkout ${sha}` : `git checkout <merge commit of pull request ${view.pr}>`;
  const runs = roles.map((role) => `npx vitest run tests/blind/pr-${view.pr}.${role}.test.ts`).join("\n");
  const ids = view.cases.map((item) => item.caseId);
  const where = SAFE_ID.test(ledger.run.id) && ids.every((id) => SAFE_ID.test(id)) ? ids.map((id) => `runs/${ledger.run.id}/cases/${id}/evidence/`).join(", ") : "the case evidence folder";
  return `<details><summary>Reproduce it</summary><pre>${esc(`${checkout}\n${runs}`)}</pre><p class="label">Blind test files are kept in ${esc(where)}</p></details>`;
}

function fixNote(fix: CaseResult["fix"]): string {
  if (fix.state === "none") return "";
  const where = fix.prUrl === null ? "" : ` (${link(fix.prUrl, "pull request")})`;
  return `<p class="label">Fix: ${esc(fix.state.replaceAll("_", " "))}${where}</p>`;
}

function caseCard(view: PrView, ledger: Ledger): string {
  const tamperedTag = view.tamper.length > 0;
  const tags = `${view.verdict}${tamperedTag ? " tampered" : ""}`;
  const sticker = tamperedTag ? `<span class="sticker">tampered</span>` : "";
  const ruling = quotedRuling(view, "code_wrong") ?? quotedRuling(view, "unclear");
  const title = `${link(prUrl(ledger, view.pr), `#${view.pr}`)} ${esc(clip(view.main.title, 160))}`;
  const note = fixNote(view.main.fix);
  return `<article class="card case" id="pr-${view.pr}" data-tags="${tags}"><div class="case-head">${stamp(view.verdict)}${sticker}<h3>${title}</h3></div><p>${esc(clip(view.main.reason))}</p>${quoteBlock(ruling)}${note}${testsTable(view.cases.flatMap((item) => item.outcomes))}${reproduceCommand(view, ledger)}</article>`;
}

function filters(figures: Figures): string {
  const options: [string, string, number][] = [
    ["all", "All", figures.questioned],
    ...VERDICTS.map((verdict): [string, string, number] => [verdict, verdict[0]?.toUpperCase() + verdict.slice(1), figures.counts[verdict]]),
    ["tampered", "Tampered", figures.tampered],
  ];
  return options
    .map(([tag, label, count]) => `<input type="radio" name="verdict" id="f-${tag}"${tag === "all" ? " checked" : ""}><label for="f-${tag}">${esc(label)} (${count})</label>`)
    .join("");
}

function casesSection(figures: Figures, ledger: Ledger): string {
  if (figures.views.length === 0) return `<section aria-labelledby="cases"><h2 id="cases">Case cards</h2><p class="empty">No cases were opened.</p></section>`;
  const cards = figures.views.map((view) => caseCard(view, ledger)).join("");
  return `<section aria-labelledby="cases"><h2 id="cases">Case cards</h2><div class="board" role="radiogroup" aria-labelledby="filter-label"><p class="label" id="filter-label">Show only</p>${filters(figures)}<div class="cases">${cards}</div></div></section>`;
}

function item(label: string, html: string, wide = false): string {
  return `<div${wide ? ` class="wide"` : ""}><dt>${esc(label)}</dt><dd>${html}</dd></div>`;
}

function restartsText(ledger: Ledger, figures: Figures): string {
  if (ledger.restarts.length === 0) return "None. The shift never died.";
  const lines = ledger.restarts.map((restart) => `<li>${esc(restart.at)}: ${restart.planned ? "planned crash (declared before the night), then resumed" : "unplanned crash, then resumed"}</li>`);
  return `${figures.plannedRestarts} planned, ${figures.unplannedRestarts} unplanned. Each was followed by a resume from the checkpoint.<ul>${lines.join("")}</ul>`;
}

function unprovenText(figures: Figures, ledger: Ledger): string {
  const open = figures.views.filter((view) => view.verdict === "unproven");
  if (open.length === 0) return "None.";
  const lines = open.map((view) => `<li>${link(prUrl(ledger, view.pr), `#${view.pr}`)}: ${esc(clip(view.main.reason))}</li>`);
  return `<ul>${lines.join("")}</ul>`;
}

function alibiSection(figures: Figures, ledger: Ledger): string {
  const rooms = `${figures.roomsClean} of ${figures.roomsTotal} clean`;
  const planted = `${figures.plantedCaught} of ${figures.plantedTotal} caught`;
  const items = [
    item("Hours run", hoursText(figures.hours)),
    item("Longest untouched stretch", `${hoursText(figures.longestUntouchedHours)} hours`),
    item("Crashes and recoveries", restartsText(ledger, figures), true),
    item("Waiting on the model's quota", `${figures.quotaWaitMinutes} minutes`),
    item("Blind rooms", rooms),
    item("Denied peeks", `${figures.deniedAttempts}`),
    item("Planted bugs in proven pull requests", planted),
    item("Cost", money(figures.costUsd)),
    item("Unproven cases and why", unprovenText(figures, ledger), true),
    item("Commit", `<code>${esc(ledger.run.commit)}</code>`),
    item("Canary key hash (SHA-256)", `<code>${esc(ledger.run.canaryHash)}</code>`, true),
  ];
  return `<section aria-labelledby="alibi"><h2 id="alibi">My own alibi</h2><div class="card"><dl class="alibi-grid">${items.join("")}</dl></div></section>`;
}

function keyRow(row: KeyRow, ledger: Ledger): string {
  const line = row.planted.line === null ? "" : `:${row.planted.line}`;
  const where = row.planted.file === "" ? "" : ` in <code>${esc(row.planted.file)}${line}</code>`;
  const change = row.planted.from === "" ? "" : `: <code>${esc(clip(row.planted.from, 60))}</code> became <code>${esc(clip(row.planted.to, 60))}</code>`;
  const extra = row.tampered ? ", tampered" : "";
  const outcome = row.verdict === null ? "never questioned" : `${row.verdict}${extra}`;
  const status = row.caught ? `<td class="pass">caught</td>` : `<td class="fail">MISSED</td>`;
  return `<tr>${status}<td>${link(prUrl(ledger, row.planted.pr), `#${row.planted.pr}`)}</td><td>${esc(row.planted.slug)}${where}${change}</td><td>${esc(outcome)}</td></tr>`;
}

function keySection(figures: Figures, ledger: Ledger, key: PlantedCase[]): string {
  const rows = keyRows(figures.views, key);
  const caught = rows.filter((row) => row.caught).length;
  const head = `<tr><th scope="col">Result</th><th scope="col">Pull request</th><th scope="col">What was planted</th><th scope="col">What Alibi said</th></tr>`;
  const table = rows.length === 0 ? `<p class="empty">The key lists no planted cases.</p>` : `<div class="tablewrap"><table><thead>${head}</thead><tbody>${rows.map((row) => keyRow(row, ledger)).join("")}</tbody></table></div>`;
  return `<section aria-labelledby="key"><h2 id="key">The answer key, revealed</h2><div class="card"><p>${caught} of ${rows.length} planted cases caught. Caught means the verdict was broken or disputed, or tampering was flagged. Misses come first.</p>${table}</div></section>`;
}

function masthead(ledger: Ledger, figures: Figures, words: ClerkWords): string {
  const banner = ledger.run.standIn
    ? `<p class="banner" role="note">STAND-IN MODE: this night used stand-in tools, not the real Tirion, GitHub or SonarQube. Read it as a rehearsal.</p>`
    : "";
  return `<header class="masthead">${banner}<p class="label">Alibi morning report, ${esc(dateOf(ledger))}, ${link(repoUrl(ledger), ledger.run.target)}</p><h1>${esc(words.headline)}</h1><p class="count">${esc(sentence(figures))}</p><p>${esc(words.summary)}</p><nav aria-label="Sections" class="label"><a href="#needs">Needs you</a> | <a href="#cases">Case cards</a> | <a href="#alibi">My own alibi</a></nav></header>`;
}

function footer(ledger: Ledger): string {
  const id = SAFE_ID.test(ledger.run.id) ? ledger.run.id : "<id>";
  return `<footer><h2 id="verify">How to check me</h2><p>Every step is in a hash-chained log. Check that nobody edited it:</p><pre>${esc(`npm run verify-log -- runs/${id}`)}</pre><p>Alibi never merges. It opens draft pull requests, marks one ready only when SonarQube is green on exactly its commit, and leaves the merge button to you.</p></footer>`;
}

// One self-contained HTML file: no script, no font, no image, no outside request.
export function renderReport(ledger: Ledger, words: ClerkWords, key?: PlantedCase[]): string {
  const figures = figuresOf(ledger);
  const said = checkedWords(words, ledger);
  const title = `Alibi morning report: ${ledger.run.target}, ${dateOf(ledger)}`;
  const csp = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const parts = [
    `<main>`,
    masthead(ledger, figures, said),
    needsSection(figures, ledger),
    casesSection(figures, ledger),
    alibiSection(figures, ledger),
    key === undefined ? "" : keySection(figures, ledger, key),
    footer(ledger),
    `</main>`,
  ];
  const style = `${STYLE}\n${filterRules([...VERDICTS, "tampered"])}`;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${esc(title)}</title><style>${style}</style></head><body>${parts.join("\n")}</body></html>\n`;
}
