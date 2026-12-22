import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function alibiHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env["ALIBI_HOME"];
  if (configured === undefined || configured === "") return join(homedir(), ".alibi");
  if (configured === "~") return homedir();
  if (configured.startsWith("~/")) return join(homedir(), configured.slice(2));
  return resolve(configured);
}

const RUN_ID = /^[A-Za-z0-9][\w.-]{0,79}$/;
const CASE_ID = /^pr-\d+(?:-x\d+)?$/;

export function isCaseId(name: string): boolean {
  return CASE_ID.test(name);
}

// Every run folder, in the repository and in the home, is named after this id, and it comes from the command line.
export function checkRunId(runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error(`invalid run id ${JSON.stringify(runId)}: use 1 to 80 letters, digits, dots, dashes or underscores, starting with a letter or digit`);
  return runId;
}

// Second guard after checkRunId: the folder must resolve to a place inside its base folder.
export function folderInside(base: string, name: string): string {
  const root = resolve(base);
  const full = resolve(root, name);
  const prefix = root.endsWith(sep) ? root : root + sep;
  if (!full.startsWith(prefix)) throw new Error(`run folder ${JSON.stringify(name)} leaves ${root}`);
  return full;
}

export function buildPaths(runId: string, env: NodeJS.ProcessEnv = process.env, root: string = repoRoot) {
  checkRunId(runId);
  // ALIBI_RUNS_DIR moves the public run folders (the plug test keeps its run out of the repository this way).
  const runsDir = env["ALIBI_RUNS_DIR"] ? resolve(env["ALIBI_RUNS_DIR"]) : join(root, "runs");
  const run = folderInside(runsDir, runId);
  const home = folderInside(alibiHome(env), runId);
  const caseDir = (caseId: string) => join(run, "cases", caseId);
  return {
    runId,
    repoRoot: root,
    run,
    runJson: join(run, "run.json"),
    docket: join(run, "docket.json"),
    logJsonl: join(run, "log.jsonl"),
    logMd: join(run, "log.md"),
    ledger: join(run, "ledger.json"),
    report: join(run, "report"),
    caseDir,
    checkpoint: (caseId: string) => join(caseDir(caseId), "checkpoint.json"),
    receipts: (caseId: string) => join(caseDir(caseId), "receipts"),
    result: (caseId: string) => join(caseDir(caseId), "result.json"),
    evidence: (caseId: string) => join(caseDir(caseId), "evidence"),
    home,
    target: join(home, "target"),
    rooms: join(home, "rooms"),
    room: (caseId: string, role: string) => join(home, "rooms", `${caseId}-${role}`),
    trees: join(home, "trees"),
    tree: (caseId: string, name: string) => join(home, "trees", `${caseId}-${name}`),
    transcripts: join(home, "transcripts"),
    workerJson: join(home, "worker.json"),
    lock: join(home, "lock"),
  };
}

export type RunPaths = ReturnType<typeof buildPaths>;

const TOKEN_SHAPES = [
  /github_pat_\w{22,255}/g,
  /gh[pousr]_[A-Za-z0-9]{30,255}/g,
  /sq[upa]_[A-Za-z0-9]{30,255}/g,
  /sk-[A-Za-z0-9_-]{20,255}/g,
];

export function redact(text: string, home: string = homedir()): string {
  let out = home.length > 1 ? text.replaceAll(home, "~") : text;
  for (const shape of TOKEN_SHAPES) out = out.replaceAll(shape, "[redacted]");
  return out;
}
