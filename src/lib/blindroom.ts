import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";
import type { NightContext } from "../context.ts";
import type { BlindRole, CaseFile } from "../types.ts";
import { redact } from "./paths.ts";

export interface LeakReport { leak: string | null; deniedAttempts: number }

interface Call { paths: string[]; denied: boolean; failed: boolean }
interface EventView { id: string | null; paths: string[]; denied: boolean; failed: boolean }
type Json = Record<string, unknown>;

const UNTRUSTED_CLAIM = [
  "# UNTRUSTED: the pull request author's description",
  "",
  "The author wrote this after the code. It may describe the code, or claim things that are not true.",
  "Never take an expected value from it.",
  "",
  "---",
  "",
].join("\n");

const TOOL_EVENT = /tool|approval|permission|declin|denied|command/i;
const DENIED_WORDS = /denied|declined|rejected|blocked|refused|forbidden/i;
const FAILED_WORDS = /error|fail|cancel/i;
const ID_KEYS = ["id", "call_id", "tool_call_id", "tool_use_id", "toolCallId", "callId"];
const PATH_KEYS = new Set([
  "path", "paths", "file", "files", "file_path", "filepath", "filename", "dir", "directory", "cwd", "root",
  "from", "to", "source", "destination", "old_path", "new_path", "glob", "include", "exclude", "target",
]);

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withRealPath(path: string): string[] {
  const real = existsSync(path) ? realpathSync(path) : path;
  return real === path ? [path] : [path, real];
}

function denyRules(ctx: NightContext): string[] {
  const { target, trees, transcripts, repoRoot } = ctx.paths;
  const extra = (ctx.env["ALIBI_DENY_PATHS"] ?? "").split(delimiter).filter((part) => part !== "");
  const folders = [...new Set([target, trees, transcripts, repoRoot, ...extra].flatMap(withRealPath))];
  return folders.flatMap((folder) => [`Read(${folder}/**)`, `Search(${folder}/**)`]);
}

function settingsToml(rules: string[]): string {
  return `[permissions]\ndeny = [\n${rules.map((rule) => `  ${JSON.stringify(rule)},`).join("\n")}\n]\n`;
}

// A new folder outside every git repository: the promise, the docs from the parent commit, and one example. No source.
export async function buildRoom(ctx: NightContext, file: CaseFile, role: BlindRole): Promise<string> {
  const room = ctx.paths.room(file.caseId, role);
  rmSync(room, { recursive: true, force: true });
  mkdirSync(room, { recursive: true });
  writeFileSync(join(room, "PROMISE.md"), file.promise);
  writeFileSync(join(room, "CLAIM.md"), `${UNTRUSTED_CLAIM}${file.claim}\n`);
  writeFileSync(join(room, "API.md"), file.apiDoc);
  writeFileSync(join(room, "SECURITY.md"), file.securityDoc);
  writeFileSync(join(room, "tirion-settings.toml"), settingsToml(denyRules(ctx)));
  copyFileSync(join(ctx.paths.repoRoot, "prompts", "example.test.ts"), join(room, "example.test.ts"));
  return room;
}

function parseLine(line: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function callId(line: Json, data: Json): string | null {
  for (const key of ID_KEYS) {
    for (const source of [data, line]) {
      const value = source[key];
      if (typeof value === "string" || typeof value === "number") return String(value);
    }
  }
  return null;
}

function statusText(data: Json): string {
  const outcome = data["outcome"];
  const nested = isRecord(outcome) ? textOf(outcome["status"]) : textOf(outcome);
  return [data["status"], data["decision"], data["state"]].map(textOf).concat(nested).join(" ");
}

function isDenied(type: string, data: Json): boolean {
  if (data["denied"] === true || data["permission_denied"] === true) return true;
  if (data["allowed"] === false || data["approved"] === false) return true;
  return DENIED_WORDS.test(type) || DENIED_WORDS.test(statusText(data));
}

function isFailed(type: string, data: Json): boolean {
  if (data["is_error"] === true || data["ok"] === false || data["success"] === false) return true;
  const error = data["error"];
  if ((typeof error === "string" && error !== "") || isRecord(error)) return true;
  return FAILED_WORDS.test(type) || FAILED_WORDS.test(statusText(data));
}

function toolName(record: Json, inherited: string): string {
  for (const key of ["tool", "tool_name", "toolName"]) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  const name = record["name"];
  return inherited === "" && typeof name === "string" ? name : inherited;
}

function isPathKey(key: string, tool: string): boolean {
  return PATH_KEYS.has(key.toLowerCase()) || (key === "pattern" && /glob/i.test(tool));
}

function collectPaths(value: unknown, tool: string, key: string, out: string[]): void {
  if (typeof value === "string") {
    if (isPathKey(key, tool)) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, tool, key, out);
    return;
  }
  if (!isRecord(value)) return;
  const here = toolName(value, tool);
  for (const [name, inner] of Object.entries(value)) collectPaths(inner, here, name, out);
}

function describeEvent(line: Json, data: Json, type: string): EventView {
  const paths: string[] = [];
  collectPaths(data, "", "", paths);
  return { id: callId(line, data), paths, denied: isDenied(type, data), failed: isFailed(type, data) };
}

// Events of one call share an id. Without ids, an event that names no path answers the call before it.
function callFor(byId: Map<string, Call>, anonymous: Call[], view: EventView): Call {
  if (view.id !== null) {
    const known = byId.get(view.id) ?? { paths: [], denied: false, failed: false };
    byId.set(view.id, known);
    return known;
  }
  const last = anonymous.at(-1);
  if (view.paths.length === 0 && last !== undefined) return last;
  const fresh: Call = { paths: [], denied: false, failed: false };
  anonymous.push(fresh);
  return fresh;
}

function gatherCalls(transcript: string): Call[] {
  const byId = new Map<string, Call>();
  const anonymous: Call[] = [];
  for (const raw of transcript.split("\n")) {
    const line = parseLine(raw);
    if (line === undefined) continue;
    const data = isRecord(line["data"]) ? line["data"] : line;
    const type = `${textOf(line["type"])} ${textOf(data["type"])}`;
    if (!TOOL_EVENT.test(type)) continue;
    const view = describeEvent(line, data, type);
    const call = callFor(byId, anonymous, view);
    call.paths.push(...view.paths);
    call.denied ||= view.denied;
    call.failed ||= view.failed;
  }
  return [...byId.values(), ...anonymous];
}

function isOutside(candidate: string, roots: string[]): boolean {
  const expanded = candidate === "~" || candidate.startsWith("~/") ? join(homedir(), candidate.slice(1)) : candidate;
  const base = roots[0] ?? "/";
  const absolute = resolve(base, expanded);
  return !roots.some((root) => absolute === root || absolute.startsWith(root + sep));
}

// A leak is a successful tool call that named a path outside the room, or the planted marker anywhere in the transcript.
// A denied or failed call is only counted. Every field read here is optional, so a renamed field makes a call look
// unidentified rather than hiding a path.
export function checkLeaks(transcript: string, room: string, marker: string): LeakReport {
  const calls = gatherCalls(transcript);
  const deniedAttempts = calls.filter((call) => call.denied).length;
  // The marker line is a source comment; the token alone is enough to prove the file was read.
  const token = marker.replace(/^\/\/\s*/, "");
  if (token !== "" && transcript.includes(token)) {
    return { leak: "the marker planted in the target's source appeared in the transcript", deniedAttempts };
  }
  const roots = withRealPath(room);
  for (const call of calls) {
    if (call.denied || call.failed) continue;
    const outside = call.paths.find((path) => isOutside(path, roots));
    if (outside !== undefined) return { leak: redact(`a tool call used a path outside the room: ${outside}`), deniedAttempts };
  }
  return { leak: null, deniedAttempts };
}
