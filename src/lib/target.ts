import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_GH_BIN } from "./defaults.ts";
import { run } from "./exec.ts";
import { sha256 } from "./files.ts";
import type { Logger } from "./log.ts";
import type { RunPaths } from "./paths.ts";
import { redact } from "./paths.ts";

export interface Target { repo: string; dir: string; sonarKey: string }

// Untracked and listed in .git/info/exclude, so it never reaches a commit. A reader of the source would see it.
export const MARKER_FILE = "src/alibi-marker.txt";

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const NPM_STAMP = ".alibi-lock-hash";

// "owner/repo" is a GitHub repository; anything that looks like a path or URL is used as it is (tests, stand-ins).
export function remoteUrl(repo: string): string {
  const looksLikeLocation = repo.startsWith("/") || repo.startsWith(".") || repo.includes("://");
  return looksLikeLocation ? repo : `https://github.com/${repo}.git`;
}

export async function git(dir: string, args: string[]): Promise<string> {
  const result = await run("git", args, { cwd: dir, env: GIT_ENV, input: "" });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed (${result.code}): ${redact(result.stderr.trim())}`);
  return result.stdout;
}

export function sonarKeyOf(repo: string): string {
  const name = repo.includes("://") || repo.startsWith("/") || repo.startsWith(".") ? (repo.split("/").filter(Boolean).at(-1) ?? repo) : repo;
  return name.replace(/\.git$/, "").replaceAll("/", "_");
}

// Empty when the clone has no marker yet, so callers can skip the check instead of failing.
export function readMarker(target: Target): string {
  const file = join(target.dir, MARKER_FILE);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

function plantMarker(dir: string, text: string): void {
  const file = join(dir, MARKER_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${text}\n`);
}

function excludeMarker(cloneDir: string): void {
  const file = join(cloneDir, ".git", "info", "exclude");
  mkdirSync(dirname(file), { recursive: true });
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!current.split("\n").includes(MARKER_FILE)) appendFileSync(file, `${current.endsWith("\n") || current === "" ? "" : "\n"}${MARKER_FILE}\n`);
}

async function installDependencies(dir: string, log: Logger): Promise<void> {
  const lock = join(dir, "package-lock.json");
  if (!existsSync(lock)) return;
  const stamp = join(dir, "node_modules", NPM_STAMP);
  const hash = sha256(readFileSync(lock));
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === hash) return;
  log.append("STEP", "installing the target's dependencies with npm ci", { step: "target" });
  const result = await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir, timeoutMs: 600_000 });
  if (result.code !== 0) throw new Error(`npm ci failed (${result.code}): ${redact(result.stderr.trim()).slice(-500)}`);
  writeFileSync(stamp, hash);
}

// Clone or fetch, plant the marker, install dependencies once.
export async function prepareTarget(repo: string, paths: RunPaths, log: Logger): Promise<Target> {
  const dir = paths.target;
  const target: Target = { repo, dir, sonarKey: sonarKeyOf(repo) };
  if (existsSync(join(dir, ".git"))) {
    await git(dir, ["fetch", "origin", "--prune"]);
  } else {
    mkdirSync(dirname(dir), { recursive: true });
    const clone = await run("git", [...credentialArgs(process.env["ALIBI_GH_BIN"] ?? DEFAULT_GH_BIN), "clone", remoteUrl(repo), dir], { env: GIT_ENV });
    if (clone.code !== 0) throw new Error(`git clone failed (${clone.code}): ${redact(clone.stderr.trim())}`);
  }
  excludeMarker(dir);
  if (!existsSync(join(dir, MARKER_FILE))) plantMarker(dir, `// alibi-marker-${randomBytes(12).toString("hex")}`);
  await installDependencies(dir, log);
  log.append("STEP", `target ready: ${repo}`, { step: "target" });
  return target;
}

// Credentials come from gh itself, never from a token in the environment. The first helper is cleared so no other one answers.
export function credentialArgs(bin: string): string[] {
  const quoted = /^[\w./-]+$/.test(bin) ? bin : `'${bin.replaceAll("'", "'\\''")}'`;
  return ["-c", "credential.helper=", "-c", `credential.helper=!${quoted} auth git-credential`];
}

function treeDir(paths: RunPaths, name: string): string {
  return join(paths.trees, name);
}

// Copy-on-write where the file system allows it, a plain copy otherwise.
async function copyDependencies(from: string, to: string): Promise<void> {
  const source = join(from, "node_modules");
  if (!existsSync(source)) return;
  const fast = process.platform === "darwin" ? ["-cR"] : ["-R", "--reflink=auto"];
  const attempt = await run("cp", [...fast, source, join(to, "node_modules")]);
  if (attempt.code === 0) return;
  rmSync(join(to, "node_modules"), { recursive: true, force: true });
  const plain = await run("cp", ["-R", source, join(to, "node_modules")]);
  if (plain.code !== 0) throw new Error(`could not copy node_modules: ${redact(plain.stderr.trim())}`);
}

export async function removeTree(target: Target, paths: RunPaths, name: string): Promise<void> {
  const dir = treeDir(paths, name);
  let branch = "";
  if (existsSync(dir)) {
    branch = (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim();
    await git(target.dir, ["worktree", "remove", "--force", dir]).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
  await git(target.dir, ["worktree", "prune"]);
  if (branch.startsWith("alibi/")) await git(target.dir, ["branch", "-D", branch]).catch(() => undefined);
}

export async function freshTree(target: Target, paths: RunPaths, name: string, ref: string, branch?: string): Promise<string> {
  const dir = treeDir(paths, name);
  await removeTree(target, paths, name);
  mkdirSync(paths.trees, { recursive: true });
  const add = branch === undefined ? ["worktree", "add", "--detach", dir, ref] : ["worktree", "add", "-B", branch, dir, ref];
  await git(target.dir, add);
  await copyDependencies(target.dir, dir);
  excludeMarker(target.dir);
  const marker = readMarker(target);
  if (marker !== "") plantMarker(dir, marker);
  return dir;
}
