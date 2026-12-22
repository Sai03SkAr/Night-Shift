// Plants one mechanical bug in the shop's working tree, the way mutation testing does. No AI is involved.
// It changes one operator, number or boolean on a line this change added (or, for `existing`, in a file it touched), picks a change that one to three
// tests notice, and removes those tests from the tree (or skips them, when they already exist on main).
// The removed tests are the proof that the bug breaks promised behaviour. They go only to the sealed key.
// usage: node plant.mjs <shop> <key folder> <slug> <new|existing>     exit 0 = planted, 3 = nothing suitable
import { execFileSync, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const [shop, keyDir, slug, mode] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { cwd: shop, encoding: "utf8", maxBuffer: 5e7 });
const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const SWAP = { "<": "<=", "<=": "<", ">": ">=", ">=": ">", "===": "!==", "!==": "===", "&&": "||", "||": "&&", "+": "-", "-": "+" };

function addedLines() {
  git("add", "-AN");
  const lines = [];
  let file, line;
  for (const row of git("diff", "HEAD", "-U0", "--", "src").split("\n")) {
    if (row.startsWith("+++ b/")) file = row.slice(6);
    else if (row.startsWith("@@")) line = Number(/\+(\d+)/.exec(row)[1]);
    else if (row.startsWith("+") && !row.startsWith("+++")) lines.push(`${file}:${line++}`);
  }
  return new Set(lines);
}

function changesIn(file, added) {
  const text = readFileSync(join(shop, file), "utf8");
  const source = parse(file, text);
  const found = [];
  const add = (node, to) => {
    const start = node.getStart(source);
    const line = source.getLineAndCharacterOfPosition(start).line + 1;
    if (mode === "existing" || added.has(`${file}:${line}`)) found.push({ file, line, from: node.getText(source), to, start, end: node.getEnd() });
  };
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && SWAP[node.operatorToken.getText(source)]) add(node.operatorToken, SWAP[node.operatorToken.getText(source)]);
    // Status codes are left alone: 404 becoming 405 is not a slip anyone makes.
    if (ts.isNumericLiteral(node) && !/^[2-5]\d\d$/.test(node.text)) add(node, String(Number(node.text) + 1));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.map((change) => ({ ...change, original: text, mutated: text.slice(0, change.start) + change.to + text.slice(change.end) }));
}

function failingTests() {
  const out = join(keyDir, "vitest.json");
  rmSync(out, { force: true });
  spawnSync("node_modules/.bin/vitest", ["run", "--reporter=json", `--outputFile=${out}`], { cwd: shop, timeout: 60_000 });
  let report;
  try { report = JSON.parse(readFileSync(out, "utf8")); } catch { return null; }
  if (report.testResults.some((f) => f.status === "failed" && f.assertionResults.length === 0)) return null;
  return report.testResults.flatMap((f) => f.assertionResults.filter((t) => t.status === "failed").map((t) => ({ file: relative(shop, f.name), title: t.title })));
}

function testCall(source, title) {
  let hit;
  const visit = (node) => {
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && /^(it|test)$/.test(node.expression.expression.getText(source))) {
      const name = node.expression.arguments[0];
      if (name && ts.isStringLiteralLike(name) && name.text === title) hit = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hit;
}

// Takes each noticing test out of the suite. Returns the proof, or null when a test cannot be handled cleanly.
function quieten(tests) {
  const proof = [];
  for (const { file, title } of tests) {
    const path = join(shop, file);
    const text = readFileSync(path, "utf8");
    const node = testCall(parse(file, text), title);
    if (!node) return null;
    const start = node.getStart(), body = text.slice(start, node.getEnd());
    proof.push({ file, title, body });
    const kept = mode === "existing" ? body.replace(/^(it|test)\(/, "$1.skip(") : "";
    writeFileSync(path, text.slice(0, start) + kept + text.slice(node.getEnd()).replace(kept ? /^$/ : /^\n\n?/, kept ? "" : "\n"));
  }
  return proof;
}

function onMain({ file, title }) {
  const old = spawnSync("git", ["show", `HEAD:${file}`], { cwd: shop, encoding: "utf8" });
  return old.status === 0 && old.stdout.includes(title);
}

const added = addedLines();
const files = [...new Set([...added].map((entry) => entry.split(":")[0]))].filter((f) => f.endsWith(".ts"));
const changes = files.flatMap((file) => changesIn(file, added));
for (let i = changes.length - 1; i > 0; i--) { const j = randomInt(i + 1); [changes[i], changes[j]] = [changes[j], changes[i]]; }
for (const change of changes.slice(0, 25)) {
  const path = join(shop, change.file);
  writeFileSync(path, change.mutated);
  const noticed = failingTests();
  const usable = noticed && noticed.length >= 1 && noticed.length <= 3 && noticed.every((t) => onMain(t) === (mode === "existing"));
  if (usable) {
    const before = new Map(noticed.map((t) => [t.file, readFileSync(join(shop, t.file), "utf8")]));
    const proof = quieten(noticed);
    const clean = proof && failingTests()?.length === 0 && spawnSync("npm", ["run", "typecheck"], { cwd: shop }).status === 0;
    if (clean) {
      const { file, line, from, to } = change;
      writeFileSync(join(keyDir, `${slug}.json`), JSON.stringify({ slug, mode, file, line, from, to, proof }, null, 1));
      process.exit(0);
    }
    for (const [file, text] of before) writeFileSync(join(shop, file), text);
  }
  writeFileSync(path, change.original);
}
process.exit(3);
