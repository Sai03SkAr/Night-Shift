#!/usr/bin/env node
// A stand-in for the `gh` program, for runs that must not touch GitHub. It answers the calls src/lib/github.ts makes.
// State lives in ALIBI_STANDIN_DIR: merged.json and issues.json are given, prs.json and created.jsonl are written here.
// `--repo` is the path of a bare git repository, which holds the branches Alibi pushes.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface StoredPr { number: number; url: string; isDraft: boolean; headRefName: string; title: string; body: string }

const dir = process.env["ALIBI_STANDIN_DIR"] ?? "";
const argv = process.argv.slice(2);

function fail(message: string): never {
  process.stderr.write(`standin gh: ${message}\n`);
  process.exit(1);
}

function flag(name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

function load<T>(name: string, fallback: T): T {
  const file = join(dir, name);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
}

function headOf(branch: string): string {
  const remote = flag("--repo") ?? fail("--repo is missing");
  try {
    return execFileSync("git", ["--git-dir", remote, "rev-parse", `refs/heads/${branch}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function openView(pr: StoredPr): Record<string, unknown> {
  return { number: pr.number, url: pr.url, isDraft: pr.isDraft, headRefOid: headOf(pr.headRefName) };
}

function listPrs(): unknown {
  if (flag("--state") === "merged") return load<unknown[]>("merged.json", []);
  const head = flag("--head");
  return load<StoredPr[]>("prs.json", []).filter((pr) => head === undefined || pr.headRefName === head).map(openView);
}

function createPr(): void {
  const stored = load<StoredPr[]>("prs.json", []);
  const head = flag("--head") ?? fail("--head is missing");
  const number = 100 + stored.length;
  const body = readFileSync(0, "utf8");
  const pr: StoredPr = { number, url: `https://github.test/standin/pull/${number}`, isDraft: argv.includes("--draft"), headRefName: head, title: flag("--title") ?? "", body };
  writeFileSync(join(dir, "prs.json"), JSON.stringify([...stored, pr]));
  appendFileSync(join(dir, "created.jsonl"), `${JSON.stringify({ number, head })}\n`);
  process.stdout.write(`${pr.url}\n`);
}

function readyPr(): void {
  const number = Number(argv[2]);
  const stored = load<StoredPr[]>("prs.json", []);
  writeFileSync(join(dir, "prs.json"), JSON.stringify(stored.map((pr) => (pr.number === number ? { ...pr, isDraft: false } : pr))));
  appendFileSync(join(dir, "ready.jsonl"), `${JSON.stringify({ number })}\n`);
}

function viewIssue(): void {
  const issues = load<Record<string, { title: string; body: string }>>("issues.json", {});
  const found = issues[argv[2] ?? ""];
  if (found === undefined) fail(`no such issue ${argv[2] ?? ""}`);
  process.stdout.write(JSON.stringify(found));
}

if (dir === "") fail("ALIBI_STANDIN_DIR is not set");
const command = `${argv[0] ?? ""} ${argv[1] ?? ""}`;
if (command === "pr list") process.stdout.write(JSON.stringify(listPrs()));
else if (command === "pr create") createPr();
else if (command === "pr ready") readyPr();
else if (command === "pr edit") readFileSync(0);
else if (command === "issue view") viewIssue();
else if (command === "auth git-credential") process.exit(0);
else fail(`unsupported command: ${command}`);
