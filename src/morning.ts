import { OmegaRuntime, ProviderRegistry, ToolRegistry } from "@future-agi/omega-core";
import type { ContentPart, ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { killRecordedWorker } from "./lib/leftovers.ts";
import type { Logger } from "./lib/log.ts";
import type { RunPaths } from "./lib/paths.ts";
import { clerkAgent, clerkInput, clerkOutcome, fallbackWords } from "./roles/clerk.ts";
import type { ClerkWords, Ledger } from "./types.ts";

// Leaves the rest of the five minutes the night may take to end for the ledger and the report.
export const CLERK_TIMEOUT_MS = 4 * 60_000;

export interface ClerkJob {
  // The ledger as it stands before the Clerk's own cost.
  ledger: Ledger;
  // After a stop signal the Clerk is not called at all.
  stopped: boolean;
  model: ModelProvider;
  log: Logger;
  paths: Pick<RunPaths, "workerJson">;
  timeoutMs: number;
}

interface Asked { reply: string | null; failure: string | null; timedOut: boolean; costUsd: number }

function textOf(content: string | ContentPart[]): string {
  return typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

// Adds up what each answer cost, so the ledger can count the Clerk.
function counted(inner: ModelProvider, tally: { costUsd: number }): ModelProvider {
  return {
    id: inner.id,
    supports: inner.supports,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const response = await inner.generate(request);
      const cost = response.metadata?.["costUsd"];
      tally.costUsd += typeof cost === "number" ? cost : 0;
      return response;
    },
  } as ModelProvider;
}

function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

async function ask(job: ClerkJob): Promise<Asked> {
  const tally = { costUsd: 0 };
  const model = counted(job.model, tally);
  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error(`the Clerk did not answer within ${Math.round(job.timeoutMs / 1000)} seconds`));
    }, job.timeoutMs);
  });
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(model), tools: new ToolRegistry({ validateInput: false }), autoTracing: false });
  try {
    const output = await Promise.race([runtime.run(clerkAgent(model.id), { input: clerkInput(job.ledger), signal: controller.signal }), late]);
    return { reply: textOf(output.content), failure: null, timedOut, costUsd: tally.costUsd };
  } catch (error) {
    return { reply: null, failure: reasonOf(error), timedOut, costUsd: tally.costUsd };
  } finally {
    clearTimeout(timer);
  }
}

function logWords(job: ClerkJob, message: string, costUsd: number, fallback: boolean): void {
  job.log.append("STEP", message, { step: "clerk", data: { costUsd: Math.round(costUsd * 1_000_000) / 1_000_000, fallback } });
}

// The words for the Morning Report: the Clerk's when it answered usably, otherwise the built-in ones, and the log says which and why.
// Never throws, and never takes longer than `timeoutMs`.
export async function chooseWords(job: ClerkJob): Promise<ClerkWords> {
  if (job.stopped) {
    logWords(job, "the night was stopped by a signal, so the Clerk was not called and the report uses the built-in words", 0, true);
    return fallbackWords(job.ledger);
  }
  try {
    const asked = await ask(job);
    // A hung worker would otherwise outlive the night.
    if (asked.timedOut) await killRecordedWorker(job.paths.workerJson, job.log);
    const outcome = clerkOutcome(asked.reply, job.ledger);
    const problem = asked.failure ?? outcome.problem;
    if (problem === null) logWords(job, "the Clerk wrote the headline and summary of the report", asked.costUsd, false);
    else logWords(job, `the Clerk's answer could not be used (${problem}), so the report uses the built-in words`, asked.costUsd, true);
    return outcome.words;
  } catch (error) {
    logWords(job, `the Clerk could not be run (${reasonOf(error)}), so the report uses the built-in words`, 0, true);
    return fallbackWords(job.ledger);
  }
}
