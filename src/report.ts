import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMissing } from "./lib/files.ts";
import { isRecord } from "./lib/model-json.ts";
import { discordMessage } from "./report/discord.ts";
import { parseKey } from "./report/figures.ts";
import { renderReport } from "./report/page.ts";
import { clerkWords } from "./roles/clerk.ts";
import type { ClerkWords, Ledger, PlantedCase } from "./types.ts";

const USAGE = "usage: npm run report -- runs/<id> [--key key.json] [--words clerk-reply.json]";
const DISCORD_HOSTS = new Set(["discord.com", "discordapp.com"]);

export interface ReportDeps {
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  fetch: typeof fetch;
}

interface Options { dir: string; key: string | null; words: string | null }

function parseArgs(argv: string[]): Options | null {
  const options: Options = { dir: "", key: null, words: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--key" || arg === "--words") {
      const value = argv[i + 1];
      if (value === undefined) return null;
      options[arg === "--key" ? "key" : "words"] = value;
      i += 1;
    } else if (arg.startsWith("--") || options.dir !== "") {
      return null;
    } else {
      options.dir = arg;
    }
  }
  return options.dir === "" ? null : options;
}

function readText(file: string, what: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(isMissing(error) ? `${what} not found: ${file}` : `cannot read ${what}: ${file}`, { cause: error });
  }
}

function loadLedger(dir: string): Ledger {
  const file = join(dir, "ledger.json");
  const data: unknown = JSON.parse(readText(file, "the ledger"));
  const shaped = isRecord(data) && isRecord(data["run"]) && Array.isArray(data["cases"]) && Array.isArray(data["docket"]) && Array.isArray(data["restarts"]);
  if (!shaped) throw new Error(`${file} is not a ledger`);
  return data as unknown as Ledger;
}

// Only Discord's own webhook address is accepted, so the variable cannot send the report anywhere else.
export function discordAddress(value: string | undefined): URL | null {
  if (value === undefined || value === "") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && DISCORD_HOSTS.has(url.hostname) && url.pathname.startsWith("/api/webhooks/") ? url : null;
  } catch {
    return null;
  }
}

// Reports only the outcome. The address is never printed, not even in an error.
async function postToDiscord(text: string, deps: ReportDeps): Promise<void> {
  const configured = deps.env["ALIBI_DISCORD_WEBHOOK"];
  if (configured === undefined || configured === "") return;
  const address = discordAddress(configured);
  if (address === null) {
    deps.out("ALIBI_DISCORD_WEBHOOK is set but is not a Discord webhook address: not posting");
    return;
  }
  try {
    const response = await deps.fetch(address, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }),
    });
    deps.out(response.ok ? "posted to Discord" : `Discord refused the post (status ${response.status})`);
  } catch {
    deps.out("could not reach Discord");
  }
}

// Renders the page and the Discord text and writes both into <dir>/report. Returns the two file names and the Discord text.
export function writeReport(dir: string, ledger: Ledger, words: ClerkWords, key?: PlantedCase[]): { files: string[]; discord: string } {
  const html = renderReport(ledger, words, key);
  const discord = discordMessage(ledger, words);
  const folder = join(dir, "report");
  mkdirSync(folder, { recursive: true });
  const index = join(folder, "index.html");
  const text = join(folder, "discord.txt");
  writeFileSync(index, html);
  writeFileSync(text, `${discord}\n`);
  return { files: [index, text], discord };
}

export async function main(argv: string[], deps: ReportDeps = { env: process.env, out: console.log, fetch }): Promise<number> {
  const options = parseArgs(argv);
  if (options === null) {
    deps.out(USAGE);
    return 2;
  }
  try {
    const ledger = loadLedger(options.dir);
    const reply = options.words === null ? null : readText(options.words, "the Clerk's reply");
    const key: PlantedCase[] | undefined = options.key === null ? undefined : parseKey(readText(options.key, "the answer key"));
    const { files, discord } = writeReport(options.dir, ledger, clerkWords(reply, ledger), key);
    deps.out(`wrote ${files.join(" and ")}`);
    await postToDiscord(discord, deps);
    return 0;
  } catch (error) {
    deps.out(`report failed: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
