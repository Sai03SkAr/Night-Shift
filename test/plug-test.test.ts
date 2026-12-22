import { readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conclude, main } from "../src/plug-test.ts";
import type { Check } from "../src/plug-test.ts";
import { tempDir } from "./helpers.ts";

function printed(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call) => String(call[0])).join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("conclude", () => {
  const passing: Check = { name: "the log chain", expected: "intact", actual: "intact, 77 lines", ok: true };
  const failing: Check = { name: "verdicts", expected: "#1 proven, #2 broken", actual: "#1 proven, #2 proven", ok: false };

  it("exits 0 and says the plug test passed when every check passed", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(conclude([passing], ["ignored"])).toBe(0);
    const text = printed(out);
    expect(text).toContain("PASS  the log chain  intact, 77 lines");
    expect(text).toContain("Plug test passed.");
    expect(text).not.toContain("expected:");
    expect(text).not.toContain("ignored");
  });

  it("exits 1, shows what was expected and the night's last output when a check failed", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const output = Array.from({ length: 30 }, (_, index) => `night line ${index}`);
    expect(conclude([passing, failing], output)).toBe(1);
    const text = printed(out);
    expect(text).toContain("PASS  the log chain");
    expect(text).toContain("FAIL  verdicts       #1 proven, #2 proven   (expected: #1 proven, #2 broken)");
    expect(text).toContain("Plug test FAILED: 1 check(s).");
    expect(text).toContain("night line 29");
    expect(text).toContain("night line 5");
    expect(text).not.toContain("night line 4\n");
  });
});

describe("main", () => {
  it("runs a whole stand-in night, passes every check and leaves no folder behind", async () => {
    const scratch = tempDir();
    vi.stubEnv("TMPDIR", scratch);
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await main([])).toBe(0);
    const text = printed(out);
    const rows = text.split("\n").filter((line) => /^(PASS|FAIL) {2}/.test(line));
    expect(rows.length).toBeGreaterThanOrEqual(15);
    expect(rows.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(text).toContain("PASS  the shift was killed with SIGKILL while the fixer worked");
    expect(text).toContain("PASS  verdicts");
    expect(text).toContain("#1 proven, #2 broken, #3 proven");
    expect(text).toContain("Plug test passed.");
    expect(readdirSync(scratch).filter((name) => name.startsWith("alibi-plug-"))).toEqual([]);
  }, 90_000);
});
