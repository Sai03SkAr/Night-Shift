const MIN_QUOTE_LENGTH = 12;
const EDGE_CHARACTERS = new Set([" ", '"', "'", "\u201C", "\u201D", "\u2018", "\u2019", "\u00AB", "\u00BB"]);

// Emphasis and code marks are dropped on both sides, so `**the price**` matches "the price".
function collapse(text: string): string {
  return text.replaceAll(/[*`_]/g, "").replaceAll(/\s+/g, " ").trim();
}

function stripEdges(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && EDGE_CHARACTERS.has(text.charAt(start))) start += 1;
  while (end > start && EDGE_CHARACTERS.has(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

// True when the quote, ignoring whitespace, surrounding quotation marks and markdown marks, is in a source.
export function quoteFound(quote: string, sources: string[]): boolean {
  const needle = stripEdges(collapse(quote));
  if (needle.length < MIN_QUOTE_LENGTH) return false;
  return sources.some((source) => collapse(source).includes(needle));
}
