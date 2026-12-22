import { describe, expect, it } from "vitest";
import { quoteFound } from "../src/lib/quotes.ts";

const PROMISE = "Orders over 50 dollars get free shipping.\n\nThe discount code `SAVE10` takes **ten percent** off the cart total.";

describe("quoteFound", () => {
  it("finds an exact sentence", () => {
    expect(quoteFound("Orders over 50 dollars get free shipping.", [PROMISE])).toBe(true);
  });

  it("ignores differences in whitespace and line breaks", () => {
    expect(quoteFound("Orders   over 50\n dollars get   free shipping.", [PROMISE])).toBe(true);
  });

  it("ignores surrounding quotation marks of every kind", () => {
    expect(quoteFound('"Orders over 50 dollars get free shipping."', [PROMISE])).toBe(true);
    expect(quoteFound("\u201COrders over 50 dollars get free shipping.\u201D", [PROMISE])).toBe(true);
    expect(quoteFound("'Orders over 50 dollars get free shipping.'", [PROMISE])).toBe(true);
  });

  it("ignores markdown emphasis and backticks on either side", () => {
    expect(quoteFound("takes ten percent off the cart total", [PROMISE])).toBe(true);
    expect(quoteFound("The discount code SAVE10 takes **ten percent** off", [PROMISE])).toBe(true);
    expect(quoteFound("`Orders over 50 dollars`", [PROMISE])).toBe(true);
  });

  it("rejects text that is not in any source", () => {
    expect(quoteFound("Orders over 80 dollars get free shipping.", [PROMISE])).toBe(false);
  });

  it("rejects a quote shorter than 12 characters even when it is present", () => {
    expect(quoteFound("free shippin", [PROMISE])).toBe(true);
    expect(quoteFound("free ship", [PROMISE])).toBe(false);
    expect(quoteFound('  "orders"  ', [PROMISE])).toBe(false);
  });

  it("counts the length after stripping marks", () => {
    expect(quoteFound('"""**ten percent**"""', [PROMISE])).toBe(false);
  });

  it("looks in every source", () => {
    expect(quoteFound("Admin routes refuse non-admins.", ["nothing here", "Admin routes refuse non-admins."])).toBe(true);
    expect(quoteFound("Admin routes refuse non-admins.", [])).toBe(false);
  });

  it("is case sensitive, so a reworded quote does not pass", () => {
    expect(quoteFound("ORDERS OVER 50 DOLLARS", [PROMISE])).toBe(false);
  });
});
