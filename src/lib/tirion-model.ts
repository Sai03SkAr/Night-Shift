import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContentPart, Message, ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { sha256 } from "./files.ts";
import { withReceipt } from "./receipts.ts";
import { TIRION_ROLES, runTirion } from "./tirion.ts";
import type { TirionContext, TirionRole } from "./tirion.ts";

// Agent ids in the engine are "tamper-scout", "judge" and "clerk"; the first one is the tamper role.
function roleOfAgent(id: string | undefined): TirionRole | undefined {
  const name = id === "tamper-scout" ? "tamper" : id;
  return TIRION_ROLES.find((role) => role === name);
}

export interface TirionModelOptions {
  ctx: TirionContext;
  // Where answers are remembered, so a restart never pays for the same request twice.
  receiptsDir: string;
  // Holds the empty working folder and the prompt files.
  workDir: string;
  id?: string;
  timeoutSeconds?: number;
}

interface Answer { text: string; inputTokens: number; outputTokens: number; costUsd?: number }

function textOf(content: string | ContentPart[]): string {
  if (typeof content === "string") return content;
  return content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
}

export function renderPrompt(messages: Message[]): string {
  return messages.map((message) => `## ${message.role}\n\n${textOf(message.content)}`).join("\n\n");
}

export class TirionModel implements ModelProvider {
  readonly id: string;
  readonly supports = ["text"] as const;
  private readonly options: TirionModelOptions;

  constructor(options: TirionModelOptions) {
    this.options = options;
    this.id = options.id ?? "tirion";
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const prompt = renderPrompt(request.messages);
    const key = { model: this.id, prompt };
    const answer = await withReceipt<Answer>(
      this.options.receiptsDir,
      "model",
      key,
      () => this.ask(prompt, sha256(prompt).slice(0, 16), roleOfAgent(request.agent?.id)),
      (file) => this.options.ctx.log.append("RECEIPT_USED", "model answer reused", { step: "model", data: { receipt: file } }),
    );
    return {
      content: answer.text,
      usage: { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, totalTokens: answer.inputTokens + answer.outputTokens },
      metadata: { costUsd: answer.costUsd ?? 0 },
    };
  }

  private async ask(prompt: string, name: string, role: TirionRole | undefined): Promise<Answer> {
    const { ctx, workDir, timeoutSeconds } = this.options;
    const empty = join(workDir, "empty");
    mkdirSync(empty, { recursive: true });
    mkdirSync(join(workDir, "prompts"), { recursive: true });
    const promptFile = join(workDir, "prompts", `${name}.md`);
    writeFileSync(promptFile, prompt);
    const result = await runTirion(
      { id: `model-${name}`, cwd: empty, promptFile, mode: "ask", allowTools: [], denyTools: ["*"], timeoutSeconds: timeoutSeconds ?? 300, ...(role === undefined ? {} : { role }) },
      ctx,
    );
    if (result.status !== "completed") throw new Error(`tirion answered ${result.status}: ${result.text.slice(0, 200)}`);
    return { text: result.text, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: result.costUsd };
  }
}
