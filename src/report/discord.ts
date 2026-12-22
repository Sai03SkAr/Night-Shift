import { checkedWords } from "../roles/clerk.ts";
import type { ClerkWords, Ledger } from "../types.ts";
import { figuresOf, hoursText, money, sentence } from "./figures.ts";
import { dateOf } from "./page.ts";

const MAX_LINE = 300;

// One line of plain text. An at-sign would let a pull request title ping the channel.
function plain(text: string): string {
  const flat = text.split(/\s+/).filter((word) => word !== "").join(" ").replaceAll("@", "(at)");
  return flat.length > MAX_LINE ? `${flat.slice(0, MAX_LINE)}...` : flat;
}

// Always six lines.
export function discordMessage(ledger: Ledger, words: ClerkWords): string {
  const figures = figuresOf(ledger);
  const { counts } = figures;
  const said = checkedWords(words, ledger);
  const lines = [
    `${ledger.run.standIn ? "[STAND-IN MODE] " : ""}Alibi morning report: ${ledger.run.target}, ${dateOf(ledger)}`,
    said.headline,
    sentence(figures),
    `Proven ${counts.proven}, broken ${counts.broken}, disputed ${counts.disputed}, unproven ${counts.unproven}. Tampered ${figures.tampered}, fixes ready ${figures.fixesReady}.`,
    `Ran ${hoursText(figures.hours)} hours, ${ledger.restarts.length} restarts, cost ${money(figures.costUsd)}.`,
    `Alibi never merges. Check the log: npm run verify-log -- runs/${ledger.run.id}`,
  ];
  return lines.map(plain).join("\n");
}
