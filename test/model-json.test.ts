import { describe, expect, it } from "vitest";
import { closingParen, fenced, isRecord, parseModelJson, promptText } from "../src/lib/model-json.ts";

describe("parseModelJson", () => {
  it("reads a bare value", () => {
    expect(parseModelJson('{"a": 1}')).toEqual({ a: 1 });
    expect(parseModelJson('  [1, 2]\n')).toEqual([1, 2]);
  });

  it("reads a fenced value, with or without a language tag", () => {
    expect(parseModelJson('Here you go:\n```json\n{"a": [1, 2]}\n```\nDone.')).toEqual({ a: [1, 2] });
    expect(parseModelJson('```\n{"a": 2}\n```')).toEqual({ a: 2 });
  });

  it("reads a fence made of four backticks", () => {
    expect(parseModelJson('````json\n{"a": 3}\n````')).toEqual({ a: 3 });
  });

  it("finds a value inside prose", () => {
    expect(parseModelJson('My answer is {"ok": true, "text": "a } brace"} as asked.')).toEqual({ ok: true, text: "a } brace" });
  });

  it("keeps backticks inside strings", () => {
    expect(parseModelJson('```json\n{"quote": "the `price` field"}\n```')).toEqual({ quote: "the `price` field" });
  });

  it("keeps unknown fields for the caller to ignore", () => {
    expect(parseModelJson('{"flags": [], "extra": {"x": 1}}')).toEqual({ flags: [], extra: { x: 1 } });
  });

  it("throws a clear error when there is no JSON", () => {
    expect(() => parseModelJson("I could not decide.")).toThrow("no JSON value");
    expect(() => parseModelJson('{"a": ')).toThrow("no JSON value");
    expect(() => parseModelJson("")).toThrow("no JSON value");
  });
});

describe("fenced", () => {
  it("uses three backticks for plain text", () => {
    expect(fenced("Label", "hello")).toBe("### Label\n```\nhello\n```");
  });

  it("uses a fence longer than any run of backticks inside", () => {
    const text = "a ```` b `` c";
    const lines = fenced("Label", text, "ts").split("\n");
    expect(lines[1]).toBe("`````ts");
    expect(lines.at(-1)).toBe("`````");
  });
});

describe("closingParen", () => {
  it("skips parentheses inside quoted text", () => {
    const text = 'it("a ) b", () => { call(")"); })';
    expect(closingParen(text, 2)).toBe(text.length - 1);
  });

  it("returns -1 when the parenthesis never closes", () => {
    expect(closingParen("it(", 2)).toBe(-1);
  });
});

describe("small helpers", () => {
  it("tells records from other values", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
  });

  it("reads a prompt file", () => {
    expect(promptText("judge")).toContain("Judge");
  });
});
