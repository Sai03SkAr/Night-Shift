import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelRequest } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { TirionModel, renderPrompt } from "../src/lib/tirion-model.ts";
import { harness } from "./helpers.ts";

function request(text: string): ModelRequest {
  return { messages: [{ role: "system", content: "Be brief." }, { role: "user", content: [{ type: "text", text }] }], tools: [] } as unknown as ModelRequest;
}

function model(h: ReturnType<typeof harness>) {
  return new TirionModel({ ctx: h.ctx, receiptsDir: join(h.root, "receipts"), workDir: join(h.root, "work") });
}

describe("TirionModel", () => {
  it("answers through Tirion in ask mode, in an empty folder, with every tool denied", async () => {
    const h = harness([{ do: "ok", text: "forty-two" }]);
    const response = await model(h).generate(request("what is 6 x 7?"));
    expect(response.content).toBe("forty-two");
    expect(response.usage).toMatchObject({ inputTokens: 100, outputTokens: 20, totalTokens: 120 });

    const call = h.calls()[0];
    const argv = call?.argv ?? [];
    expect(argv[argv.indexOf("--mode") + 1]).toBe("ask");
    expect(argv[argv.indexOf("--deny-tool") + 1]).toBe("*");
    expect(argv).not.toContain("--allow-tool");
    expect(call?.cwd).toMatch(/work\/empty$/);
    const promptFile = (argv[argv.indexOf("--prompt") + 1] ?? "").slice(1);
    expect(readFileSync(promptFile, "utf8")).toBe(renderPrompt(request("what is 6 x 7?").messages));
  });

  it("answers the same request once, even after a restart", async () => {
    const h = harness([{ do: "ok", text: "first" }, { do: "ok", text: "second" }]);
    const a = await model(h).generate(request("same question"));
    const b = await model(h).generate(request("same question"));
    expect(a.content).toBe("first");
    expect(b.content).toBe("first");
    expect(h.calls()).toHaveLength(1);
    expect(readFileSync(h.paths.logJsonl, "utf8")).toContain("RECEIPT_USED");

    const c = await model(h).generate(request("another question"));
    expect(c.content).toBe("second");
    expect(h.calls()).toHaveLength(2);
  });

  it("throws, and saves nothing, when Tirion does not complete", async () => {
    const h = harness([{ do: "fail" }, { do: "ok", text: "recovered" }]);
    await expect(model(h).generate(request("q"))).rejects.toThrow("failed");
    expect((await model(h).generate(request("q"))).content).toBe("recovered");
  });

  it("uses the id it is given", () => {
    const h = harness([{ do: "ok" }]);
    expect(new TirionModel({ ctx: h.ctx, receiptsDir: "r", workDir: "w", id: "alibi-tirion" }).id).toBe("alibi-tirion");
  });
});
