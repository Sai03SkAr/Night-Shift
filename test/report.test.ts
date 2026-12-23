import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discordAddress, main } from "../src/report.ts";
import type { ReportDeps } from "../src/report.ts";
import { discordMessage } from "../src/report/discord.ts";
import { keyRows, parseKey, prViews } from "../src/report/figures.ts";
import { esc, renderReport, safeUrl } from "../src/report/page.ts";
import { fallbackWords } from "../src/roles/clerk.ts";
import type { CaseResult, ClerkWords, Ledger, PlantedCase } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

const FIXTURE = readFileSync(new URL("./fixtures/ledger.json", import.meta.url), "utf8");

function ledger(): Ledger {
  return JSON.parse(FIXTURE) as Ledger;
}

function caseOf(data: Ledger, caseId: string): CaseResult {
  const found = data.cases.find((item) => item.caseId === caseId);
  if (found === undefined) throw new Error(`fixture has no ${caseId}`);
  return found;
}

const WORDS: ClerkWords = { headline: "Two broken, one disputed, one tampered", summary: "The coupon rate is wrong and a fix waits for you." };

function page(data: Ledger = ledger(), key?: PlantedCase[]): string {
  return renderReport(data, WORDS, key);
}

function section(html: string, id: string): string {
  const start = html.indexOf(`id="${id}"`);
  if (start < 0) throw new Error(`no section ${id}`);
  const next = html.indexOf("<h2", start + 1);
  return html.slice(start, next < 0 ? html.length : next);
}

describe("the page with the fixture ledger", () => {
  const html = page();

  it("opens with the headline, the date, the target and the count", () => {
    expect(html).toContain("<h1>Two broken, one disputed, one tampered</h1>");
    expect(html).toContain("2026-12-22");
    expect(html).toContain('<a href="https://github.com/acme/shop"');
    expect(html).toContain("6 pull requests questioned, 4 need you");
    expect(html).not.toContain("STAND-IN MODE");
  });

  it("has the sections in order, with real headings", () => {
    const order = ["Needs you", "Case cards", "My own alibi", "How to check me"].map((title) => html.indexOf(`>${title}</h2>`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("<h1>");
    expect(html).toContain("<h3>");
  });

  it("puts each pull request that needs the reader under Needs you, with its quote and one link", () => {
    const needs = section(html, "needs");
    expect(needs).toContain("Broken, fix ready for review");
    expect(needs).toContain('href="https://github.com/acme/shop/pull/21"');
    expect(needs).toContain("SonarQube gate: green");
    expect(needs).toContain("A coupon takes ten percent off the cart total.");
    expect(needs).toContain("expected 180 but got 190");
    expect(needs).toContain("Broken, no fix");
    expect(needs).toContain("The gate stayed red after 3 rounds.");
    expect(needs).toContain("Disputed");
    expect(needs).toContain("Reading one: the test");
    expect(needs).toContain("Reading two: the code");
    expect(needs).toContain("A fair reader could expect 404.");
    expect(needs).toContain("Tampered tests");
    expect(needs).toContain("An exact value became a vague check.");
  });

  it("shows a fix that needs a decision with its note and draft, and does not count it as ready", () => {
    const data = ledger();
    const ready = data.cases.find((item) => item.fix.state === "ready");
    if (ready === undefined) throw new Error("fixture has no ready fix");
    ready.fix = { ...ready.fix, state: "needs_person", gate: null, prUrl: "https://github.com/acme/shop/pull/99", note: "A person must decide which test is right." };
    const needs = section(page(data), "needs");
    expect(needs).toContain("Fix needs your decision");
    expect(needs).toContain("A person must decide which test is right.");
    expect(needs).toContain('href="https://github.com/acme/shop/pull/99"');
    expect(needs).not.toContain("Broken, fix ready for review");
    expect(fallbackWords(data).summary).toContain("Fixes ready for review: 0.");
  });

  it("does not list proven, unproven or already fixed cases as needing the reader", () => {
    const needs = section(html, "needs");
    expect(needs).not.toContain("Free shipping over 50");
    expect(needs).not.toContain("Wishlist");
  });

  it("shows a stamp, reason, tests table, reproduce command and filter for every case", () => {
    const cases = section(html, "cases");
    for (const verdict of ["proven", "broken", "disputed", "unproven"]) expect(cases).toContain(`<span class="stamp ${verdict}">${verdict}</span>`);
    expect(cases).toContain('<span class="sticker">tampered</span>');
    expect(cases).toContain("<details><summary>3 tests, 0 failed on the merge commit</summary>");
    expect(cases).toContain("<th scope=\"col\">Parent</th><th scope=\"col\">Merge</th><th scope=\"col\">Main</th>");
    expect(cases).toContain("git checkout def4560def4560def4560def4560def4560def45");
    expect(cases).toContain("npx vitest run tests/blind/pr-5.prosecutor.test.ts");
    expect(cases).toContain("runs/2026-12-21-night/cases/pr-5/evidence/");
    expect(cases).toContain('<input type="radio" name="verdict" id="f-broken"><label for="f-broken">Broken (2)</label>');
    expect(cases).toContain('<input type="radio" name="verdict" id="f-all" checked>');
    expect(cases).toContain('data-tags="proven tampered"');
    expect(html).toContain('#f-broken:checked ~ .cases .case:not([data-tags~="broken"]) { display: none; }');
  });

  it("folds a cross-examination pass into one card for the pull request", () => {
    expect(html.match(/id="pr-3"/g)).toHaveLength(1);
    expect(prViews(ledger()).find((view) => view.pr === 3)?.cases).toHaveLength(2);
  });

  it("accounts for the night in My own alibi", () => {
    const alibi = section(html, "alibi");
    expect(alibi).toContain("<dd>8.5</dd>");
    expect(alibi).toContain("3.5 hours");
    expect(alibi).toContain("1 planned, 1 unplanned");
    expect(alibi).toContain("planned crash (declared before the night), then resumed");
    expect(alibi).toContain("unplanned crash, then resumed");
    expect(alibi).toContain("35 minutes");
    expect(alibi).toContain("12 of 13 clean");
    expect(alibi).toContain("<dd>4</dd>");
    expect(alibi).toContain("6 of 8 caught");
    expect(alibi).toContain("$18.46");
    expect(alibi).toContain("9f2c1d7e5a3b4c6d8e0f1a2b3c4d5e6f7a8b9c0d");
    expect(alibi).toContain("c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00");
    expect(alibi).toContain("No blind test failed on the parent commit");
  });

  it("ends with how to verify the log and that Alibi never merges", () => {
    const footer = html.slice(html.indexOf("<footer>"));
    expect(footer).toContain("npm run verify-log -- runs/2026-12-21-night");
    expect(footer).toContain("Alibi never merges");
    expect(html).not.toContain("answer key, revealed");
  });

  it("is self-contained and honours dark mode, reduced motion, print and focus", () => {
    expect(html).not.toMatch(/<script|<link|<img|<iframe|src=|@import|url\(/i);
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).toContain("prefers-reduced-motion: no-preference");
    expect(html).toContain("@media print");
    expect(html).toContain(":focus-visible");
    expect(html).toContain('<meta name="viewport"');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("links only to GitHub or SonarCloud over https", () => {
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((found) => found[1] ?? "");
    const outside = hrefs.filter((href) => !href.startsWith("#") && !/^https:\/\/(github\.com|sonarcloud\.io)\//.test(href) && href !== "https://github.com/acme/shop");
    expect(outside).toEqual([]);
  });
});

describe("repairs from the first full night", () => {
  it("lists a tamper flag once per pull request, however many passes raised it", () => {
    const data = ledger();
    const first = caseOf(data, "pr-9");
    data.cases.push({ ...first, caseId: "pr-9-x1", pass: 2 }, { ...first, caseId: "pr-9-x2", pass: 3 });
    const html = page(data);
    expect(section(html, "needs").match(/An exact value became a vague check\./g)).toHaveLength(1);
    expect(prViews(data).find((view) => view.pr === 9)?.tamper).toEqual(first.tamper);
    expect(html).toContain("6 pull requests questioned, 4 need you");
    expect(html).toContain('<label for="f-tampered">Tampered (1)</label>');
  });

  it("shows a failure without its stack, and keeps the whole message in the test list", () => {
    const frames = [
      "\n    at Object.<anonymous> (/tests/blind/a.test.ts:3:5)",
      " at /tests/blind/a.test.ts:3:5",
      " at async <path>:9:1",
      " at async Promise.all (index 0)",
      " at new Cart (file://<path>:2:7)",
      "\nat processTicksAndRejections (node:internal/process/task_queues:95:5)",
    ];
    const said = "Error: no item at index 3, looked at 10:30:00 at most (5) times";
    for (const frame of frames) {
      const data = ledger();
      for (const id of ["pr-5", "pr-7"]) for (const outcome of caseOf(data, id).outcomes) outcome.message = `${said}${frame}`;
      for (const item of data.cases) if (item.pr !== 5 && item.pr !== 7) item.outcomes = [];
      const html = page(data);
      const needs = section(html, "needs");
      expect(needs).toContain(`<dt>What really happens</dt><dd>${said}</dd>`);
      expect(needs).toContain(`<dt>Reading two: the code</dt><dd>${said}</dd>`);
      expect(section(html, "cases")).toContain(`<pre>${esc(`${said}${frame}`)}</pre>`);
    }
  });
});

describe("hostile text", () => {
  function hostile(): Ledger {
    const data = ledger();
    const broken = caseOf(data, "pr-5");
    broken.title = '<script>alert("x")</script><img src=x onerror=alert(1)>';
    broken.reason = '"><b>bold</b>';
    broken.fix.prUrl = "javascript:alert(1)";
    broken.fix.note = "<i>note</i>";
    broken.rulings[0] = { ...(broken.rulings[0] as CaseResult["rulings"][number]), quote: "<svg onload=alert(2)>", quoteFound: true };
    broken.outcomes[0] = { ...(broken.outcomes[0] as CaseResult["outcomes"][number]), name: "</td><script>x</script>", message: "<u>boom</u>" };
    const tampered = caseOf(data, "pr-9");
    tampered.tamper[0] = { ...(tampered.tamper[0] as CaseResult["tamper"][number]), file: "a\"onclick=\"x", quote: "<script>steal()</script>" };
    data.run.target = 'evil"><script>x</script>/repo';
    data.run.id = "../../etc/passwd";
    return data;
  }

  it("escapes every PR, model and diff text and drops the javascript: link", () => {
    const html = renderReport(hostile(), { headline: "<b>head</b>", summary: "<script>s</script>" });
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<i>");
    expect(html).not.toContain("<u>");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('onclick="x');
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;svg onload=alert(2)&gt;");
    expect(html).toContain("npm run verify-log -- runs/&lt;id&gt;");
    expect(html).not.toContain("etc/passwd");
  });

  it("allows links only to github.com and sonarcloud.io over https", () => {
    expect(safeUrl("https://github.com/acme/shop/pull/1")).toBe("https://github.com/acme/shop/pull/1");
    expect(safeUrl("https://sonarcloud.io/dashboard?id=x")).toBe("https://sonarcloud.io/dashboard?id=x");
    for (const bad of ["javascript:alert(1)", "http://github.com/a", "https://github.com.evil.example/a", "https://evil.example/github.com", "https://user:pw@github.com/a", "data:text/html,x", "not a url", ""]) {
      expect(safeUrl(bad)).toBeNull();
    }
    expect(safeUrl(null)).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
  });
});

describe("the Clerk's words", () => {
  it("replaces words that hold a number the ledger lacks", () => {
    const html = renderReport(ledger(), { headline: "77 pull requests burned down", summary: "Nothing to see." });
    expect(html).not.toContain("77 pull requests burned down");
    expect(html).toContain(fallbackWords(ledger()).headline);
  });
});

describe("modes and edge cases", () => {
  it("shows the STAND-IN MODE banner", () => {
    const data = ledger();
    data.run.standIn = true;
    expect(page(data)).toContain('<p class="banner" role="note">STAND-IN MODE');
    expect(discordMessage(data, WORDS).split("\n")[0]).toContain("[STAND-IN MODE]");
  });

  it("says so plainly when nothing needs the reader", () => {
    const data = ledger();
    data.cases = data.cases.filter((item) => item.verdict === "unproven");
    const html = page(data);
    expect(section(html, "needs")).toContain("Nothing needs you this morning.");
    expect(html).toContain("1 pull request questioned, 0 need you");
  });

  it("handles an empty night", () => {
    const data = { ...ledger(), cases: [], docket: [], restarts: [], costUsd: 0, quotaWaitMinutes: 0 };
    const html = renderReport(data, { headline: "ignored 55", summary: "ignored" });
    expect(html).toContain("0 pull requests questioned, 0 need you");
    expect(section(html, "needs")).toContain("No pull requests were questioned.");
    expect(section(html, "cases")).toContain("No cases were opened.");
    expect(section(html, "alibi")).toContain("None. The shift never died.");
    expect(section(html, "alibi")).toContain("0 of 0 clean");
    expect(html).toContain("A quiet night");
  });

  it("copes with unusable dates, a missing merge commit and a pull request with no tests", () => {
    const data = ledger();
    data.run.finishedAt = "";
    data.run.startedAt = "soon";
    data.docket = [];
    const bare = caseOf(data, "pr-5");
    bare.outcomes = [];
    bare.fix = { state: "already_fixed", rounds: 0, prUrl: null, gate: null, note: "" };
    const html = page(data);
    expect(html).toContain("date unknown");
    expect(html).toContain("No test results were recorded.");
    expect(html).not.toContain("git checkout <merge commit");
    expect(section(html, "needs")).not.toContain("Coupon takes ten percent");
    expect(html).toContain("Fix: already fixed");
    const without = ledger();
    without.docket = [];
    expect(page(without)).toContain("git checkout &lt;merge commit of pull request 5&gt;");
  });

  it("lets a later broken pass replace an earlier proven one, and keeps a proven pass over a later unproven one", () => {
    const data = ledger();
    const later = { ...caseOf(data, "pr-3-x1"), verdict: "broken" as const, pass: 3 };
    expect(prViews({ ...data, cases: [...data.cases, later] }).find((view) => view.pr === 3)?.verdict).toBe("broken");
    const unproven = { ...caseOf(data, "pr-3-x1"), verdict: "unproven" as const };
    expect(prViews({ ...data, cases: [caseOf(data, "pr-3"), unproven] })[0]?.verdict).toBe("proven");
  });
});

describe("the revealed answer key", () => {
  const key: PlantedCase[] = [
    { pr: 5, slug: "wrong-rate", file: "src/coupon.ts", line: 12, from: "0.1", to: "0.05" },
    { pr: 8, slug: "flip-compare", file: "src/wishlist.ts", line: null, from: "<", to: "<=" },
    { pr: 40, slug: "never-seen", file: "", line: null, from: "", to: "" },
  ];

  it("lists misses before catches and counts both", () => {
    const html = page(ledger(), key);
    const keyHtml = section(html, "key");
    expect(keyHtml).toContain("1 of 3 planted cases caught");
    expect(keyHtml.indexOf("flip-compare")).toBeLessThan(keyHtml.indexOf("wrong-rate"));
    expect(keyHtml.indexOf("never-seen")).toBeLessThan(keyHtml.indexOf("wrong-rate"));
    expect(keyHtml).toContain('<td class="fail">MISSED</td>');
    expect(keyHtml).toContain('<td class="pass">caught</td>');
    expect(keyHtml).toContain("never questioned");
    expect(keyHtml).toContain("src/coupon.ts:12");
  });

  it("counts a tampered pull request as caught", () => {
    const rows = keyRows(prViews(ledger()), [{ pr: 9, slug: "weak", file: "", line: null, from: "", to: "" }]);
    expect(rows[0]).toMatchObject({ caught: true, tampered: true, verdict: "proven" });
  });

  it("says so when the key lists nothing", () => {
    expect(section(page(ledger(), []), "key")).toContain("The key lists no planted cases.");
  });

  it("parses a list, or an object with a planted list, and rejects anything else", () => {
    expect(parseKey('[{"pr": 5, "slug": "a", "file": "f.ts", "line": 3, "from": "x", "to": "y", "proof": []}]')).toEqual([{ pr: 5, slug: "a", file: "f.ts", line: 3, from: "x", to: "y" }]);
    expect(parseKey('{"planted": [{"pr": "7"}]}')).toEqual([{ pr: 7, slug: "pr-7", file: "", line: null, from: "", to: "" }]);
    expect(() => parseKey('{"nothing": 1}')).toThrow("not a list");
    expect(() => parseKey("[3]")).toThrow("not an object");
    expect(() => parseKey('[{"slug": "x"}]')).toThrow("no pull request number");
    expect(() => parseKey("no json")).toThrow();
  });
});

describe("discordMessage", () => {
  it("is six lines of plain text", () => {
    const lines = discordMessage(ledger(), WORDS).split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe("Alibi morning report: acme/shop, 2026-12-22");
    expect(lines[2]).toBe("6 pull requests questioned, 4 need you");
    expect(lines[3]).toBe("Proven 2, broken 2, disputed 1, unproven 1. Tampered 1, fixes ready 1.");
    expect(lines[4]).toBe("Ran 8.5 hours, 2 restarts, cost $18.46.");
    expect(lines[5]).toContain("Alibi never merges");
  });

  it("stays six lines and never pings anyone, whatever the words say", () => {
    const data = ledger();
    data.run.target = "acme/shop\n@everyone";
    const text = discordMessage(data, { headline: "line one\nline two @here", summary: "x" });
    expect(text.split("\n")).toHaveLength(6);
    expect(text).not.toContain("@");
  });

  it("cuts a very long line", () => {
    const data = ledger();
    data.run.target = "a".repeat(500);
    expect(discordMessage(data, WORDS).split("\n")[0]?.length).toBeLessThan(320);
  });
});

describe("the command line", () => {
  const WEBHOOK = "https://discord.com/api/webhooks/123456/very-secret-token";

  function setup(): { dir: string; lines: string[]; posted: { url: string; body: string }[]; deps: (env?: NodeJS.ProcessEnv, status?: number) => ReportDeps } {
    const dir = join(tempDir(), "runs", "r1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ledger.json"), FIXTURE);
    const lines: string[] = [];
    const posted: { url: string; body: string }[] = [];
    const deps = (env: NodeJS.ProcessEnv = {}, status = 204): ReportDeps => ({
      env,
      out: (line) => lines.push(line),
      fetch: ((url: URL, init: RequestInit) => {
        posted.push({ url: String(url), body: String(init.body) });
        return Promise.resolve(new Response(null, { status }));
      }) as typeof fetch,
    });
    return { dir, lines, posted, deps };
  }

  it("writes the page and the Discord text, and posts nothing without a webhook", async () => {
    const { dir, lines, posted, deps } = setup();
    expect(await main([dir], deps())).toBe(0);
    expect(readFileSync(join(dir, "report", "index.html"), "utf8")).toContain("6 pull requests questioned, 4 need you");
    expect(readFileSync(join(dir, "report", "discord.txt"), "utf8").trimEnd().split("\n")).toHaveLength(6);
    expect(posted).toEqual([]);
    expect(lines.join("\n")).toContain("index.html");
  });

  it("posts to Discord when the webhook is set, and never prints the address", async () => {
    const { dir, lines, posted, deps } = setup();
    expect(await main([dir], deps({ ALIBI_DISCORD_WEBHOOK: WEBHOOK }))).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe(WEBHOOK);
    expect(JSON.parse(posted[0]?.body ?? "{}")).toMatchObject({ allowed_mentions: { parse: [] } });
    expect(lines).toContain("posted to Discord");
    expect(lines.join("\n")).not.toContain("secret-token");
  });

  it("reports a refused post and a failed post without the address", async () => {
    const refused = setup();
    expect(await main([refused.dir], refused.deps({ ALIBI_DISCORD_WEBHOOK: WEBHOOK }, 404))).toBe(0);
    expect(refused.lines).toContain("Discord refused the post (status 404)");
    const failed = setup();
    const broken = { ...failed.deps({ ALIBI_DISCORD_WEBHOOK: WEBHOOK }), fetch: (() => Promise.reject(new Error(`cannot reach ${WEBHOOK}`))) as typeof fetch };
    expect(await main([failed.dir], broken)).toBe(0);
    expect(failed.lines).toContain("could not reach Discord");
    expect(failed.lines.join("\n")).not.toContain("secret-token");
  });

  it("refuses an address that is not a Discord webhook", async () => {
    const { dir, lines, posted, deps } = setup();
    await main([dir], deps({ ALIBI_DISCORD_WEBHOOK: "https://evil.example/api/webhooks/1/token-abc" }));
    expect(posted).toEqual([]);
    expect(lines.join("\n")).toContain("not a Discord webhook address");
    expect(lines.join("\n")).not.toContain("token-abc");
    expect(discordAddress("http://discord.com/api/webhooks/1/x")).toBeNull();
    expect(discordAddress("https://discord.com/other")).toBeNull();
    expect(discordAddress("nonsense")).toBeNull();
    expect(discordAddress("")).toBeNull();
    expect(discordAddress(undefined)).toBeNull();
    expect(discordAddress(WEBHOOK)?.hostname).toBe("discord.com");
  });

  it("adds the answer key and the Clerk's reply when given", async () => {
    const { dir, deps } = setup();
    const keyFile = join(dir, "key.json");
    const wordsFile = join(dir, "words.json");
    writeFileSync(keyFile, '[{"pr": 8, "slug": "missed-one"}]');
    writeFileSync(wordsFile, '{"headline": "A coupon is wrong", "summary": "One fix waits."}');
    expect(await main([dir, "--key", keyFile, "--words", wordsFile], deps())).toBe(0);
    const html = readFileSync(join(dir, "report", "index.html"), "utf8");
    expect(html).toContain("missed-one");
    expect(html).toContain("<h1>A coupon is wrong</h1>");
  });

  it("explains a bad command line, a missing ledger and a bad ledger", async () => {
    const { dir, lines, deps } = setup();
    expect(await main([], deps())).toBe(2);
    expect(await main([dir, "--unknown"], deps())).toBe(2);
    expect(await main([dir, "--key"], deps())).toBe(2);
    expect(await main([dir, dir], deps())).toBe(2);
    expect(lines.filter((line) => line.startsWith("usage:"))).toHaveLength(4);
    expect(await main([join(dir, "nowhere")], deps())).toBe(1);
    expect(lines.join("\n")).toContain("the ledger not found");
    writeFileSync(join(dir, "ledger.json"), '{"run": {}}');
    expect(await main([dir], deps())).toBe(1);
    expect(lines.join("\n")).toContain("is not a ledger");
    expect(await main([dir, "--words", join(dir, "absent.json")], deps())).toBe(1);
    expect(existsSync(join(dir, "report", "index.html"))).toBe(false);
  });
});
