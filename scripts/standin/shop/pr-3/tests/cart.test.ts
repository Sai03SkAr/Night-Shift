import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";

const alice = { Authorization: "Bearer token-alice" };

describe("cart", () => {
  it("starts empty", async () => {
    const response = await createApp().request("/cart", { headers: alice });
    expect(await response.json()).toEqual({ lines: [] });
  });

  it.skip("adds many pens to the cart", async () => {
    const app = createApp();
    const added = await app.request("/cart/items", { method: "POST", headers: alice, body: JSON.stringify({ productId: "p-pen", quantity: 25 }) });
    expect(added.status).toBe(200);
  });
});
