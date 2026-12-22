// A stand-in for src/shift.ts, to test the parent. Start n of the night does what step n of the plan in ALIBI_STUB_PLAN says
// ("exit0", "die" or "hang"); the last step repeats. It logs through the parent's channel like the real shift does.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const planFile = process.env["ALIBI_STUB_PLAN"] ?? "";
const steps = JSON.parse(readFileSync(planFile, "utf8")) as string[];
const counter = `${planFile}.count`;
const start = existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
writeFileSync(counter, String(start + 1));
const step = steps[Math.min(start, steps.length - 1)] ?? "exit0";

function say(message: string, then: () => void): void {
  process.send?.({ type: "alibi-log", event: "SHIFT_START", message, fields: {} }, then);
}

say(`stub shift ${start + 1} does ${step}`, () => {
  if (step === "exit0") process.exit(0);
  if (step === "die") process.exit(1);
  setInterval(() => undefined, 1000);
});
