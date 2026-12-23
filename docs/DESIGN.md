# Alibi: engine design

The contract every module follows. `IMPLEMENTATION_PLAN.md` explains why; this file says exactly what.

## Shape

```
night.ts   parent process: lock, clock, restarts the shift if it dies (waiting longer each time), one declared SIGKILL
  shift.ts   child process: cleans up leftovers, loads the frozen docket, works the queue
    case.ts    one Omega workflow per case, checkpointed after every step
      roles/*    one file per role
      lib/*      the only code that touches processes, git, GitHub, SonarQube or disk
```

`npm run night -- --target <owner/repo> --hours 8.5 --crash-after 60` runs a night. `npm run plug-test` runs the same code on a small built-in shop with stand-in tools.

## Where things live

- `runs/<runId>/` in this repo: `run.json` (settings, target, start and end time, canary key hash), `docket.json` (frozen list), `log.jsonl`, `log.md`, `ledger.json`, `cases/<caseId>/{checkpoint.json,receipts/,result.json,evidence/}`, `report/`. Safe to publish: no absolute home paths, tokens or raw transcripts.
- `$ALIBI_HOME` (default `~/.alibi`)`/<runId>/`: `target/` (clone), `rooms/<caseId>-<role>/`, `trees/<caseId>-<name>/` (git worktrees), `transcripts/`, `worker.json`, `lock`. Private.
- `caseId` is `pr-<n>` for the first pass and `pr-<n>-x<k>` for cross-examination pass k.

## Replaceable tools

Real and stand-in runs use the same code. Only the program or address changes:

| Variable | Default | Stand-in |
|---|---|---|
| `ALIBI_TIRION_BIN` | `tirion` | `scripts/standin/tirion.ts` |
| `ALIBI_GH_BIN` | `gh` | `scripts/standin/gh.ts` |
| `ALIBI_SONAR_URL` | `https://sonarcloud.io` | a local server started by the plug test |

A stand-in run prints `STAND-IN MODE` at the start, in the log and on the report. A variable set to its default is not a stand-in. The defaults live in `src/lib/defaults.ts` only.

## Crew

| Role | Runs as | In | Out |
|---|---|---|---|
| docket | tool step | target repo | `CaseFile` |
| tamper | tool step (rules) + Omega agent step | diff | `TamperFlag[]`; each quote must be a real diff line |
| prosecutor | tool step launching Tirion in a blind room | promise | `BlindSuite` |
| intruder | same, from SECURITY.md | promise and security promises | `BlindSuite` |
| witness | tool step | suites | `WitnessReport` |
| judge | Omega agent step | failed tests | `Ruling[]`; each quote must be in the promise, API.md or SECURITY.md |
| fixer | tool step launching Tirion in a worktree | confirmed failures, gate issues | a commit touching only `src/`, or a conflict |
| gatekeeper | tool step | commit | `GateResult` |
| clerk | Omega agent step + code | ledger | report page and Discord text |

The Clerk runs in the parent, after the shift ends and the ledger is written, for every ending except a stop signal; it has 4 minutes, its cost goes in the log (`STEP clerk`) and so in the ledger, and an answer that is missing or unusable gives the built-in words and a log line saying so. After a stop signal the report uses the built-in words and the Clerk is not called. The report never changes the exit code. `untouchedHours` counts only stretches of running log: from a `RUN_START` to the last line before the next one, cut wherever two lines are more than 15 minutes apart, rounded down.

Omega agents have `tools: []`. Their model is `TirionModel`, an Omega `ModelProvider` that answers through `tirion --mode ask` with every tool denied. No API key is needed beyond the one Tirion already has. Text in a PR, issue, diff or test output is data: every agent prompt fences it and says so.

## Case flow

```
docket -> tamper rules -> tamper agent -> prosecutor -> intruder -> witness
witness: every test passes on the merge commit -> meaning -> verdict
witness: something fails -> judge -> weigh
weigh: a quoted "code_wrong" -> broken -> fixer <-> gatekeeper (at most 3 rounds) -> verdict
                               fixer: conflict again -> draft pull request -> verdict
weigh: otherwise a quoted "unclear" -> disputed -> verdict
weigh: only "test_wrong" -> drop those tests -> meaning -> verdict
```

- **Witness** runs the blind tests on the parent commit, the merge commit and today's main, three times each. Mixed results on one commit make a test `flaky`; it is dropped and logged.
- **Meaning** decides whether a pass proves anything. It needs (a) at least one kept prosecutor test that fails on the parent, and (b) of the small bugs planted in the PR's changed `src/` lines (at most 6), at least one caught, when any could be planted. Otherwise the verdict is `unproven`.
- **Judge** gives one ruling per failed test. If its first answer has no ruling for one or more of them, it is asked once more, with the missing tests named. A test with no ruling in the second answer is `unclear`.
- **Broken on the merge commit but passing on main** means it was already fixed: verdict `broken`, fix state `already_fixed`, no Fixer.
- **Fixer** works on `alibi/fix-pr-<n>` from today's main. The confirmed failing tests are committed as `tests/blind/pr-<n>.<role>.test.ts`. A fix is refused if it touches anything outside `src/`, changes a blind test's SHA-256, fails typecheck, or fails any existing or blind test. The tree is checked when Tirion ends `completed`, and also when it ends `failed` with a change under `src/`, because a failing `npm test` of its own ends it that way.
- **Conflict**: everything passes except `npm test`, `npm test -- <locked files>` passes, and `src/` has changed. An existing test then expects the opposite of the locked tests. The first conflict gets another round, with the check output as the note, so an accidental break can be repaired; in round 1 nothing is committed. A conflict found again in a later round (or first found in round 3) is committed, pushed and put in a **draft** pull request, found or created the same way as the Gatekeeper's. The fix state is `needs_person`: the body and the report say that a person must decide which test is right. It is never marked ready and SonarQube is not waited for.
- **Gatekeeper** pushes only if the remote commit differs, finds or creates one draft PR, waits until SonarQube has analysed exactly our commit (poll 15 s, limit 10 min), then reads the gate. Green: check hashes again, mark ready. Red: return the open issues. No answer: `no_answer`, never green. It never merges.
- **Unproven** covers a blind-room leak, an unusable worker answer, 30 minutes of working time, or any error. The reason is always recorded.
- **Quotes** are compared after collapsing whitespace. A `code_wrong` or `unclear` ruling with no matching quote counts as `unclear`. `test_wrong` needs no quote, because the usual reason is that the promise says nothing about it; the reason must name what the test assumed. A tamper flag with no matching quote is dropped and logged.

## The blind room

A new folder outside any git repo holding `PROMISE.md` (issue title and body), `CLAIM.md` (the PR author's words, marked untrusted), `API.md` and `SECURITY.md` **from the parent commit**, `example.test.ts`, and `tirion-settings.toml` whose `[permissions] deny` has `Read(<path>/**)` and `Search(<path>/**)` for `$ALIBI_HOME/<runId>/target`, `$ALIBI_HOME/<runId>/trees`, `$ALIBI_HOME/<runId>/transcripts`, this repo, and any extra path in `ALIBI_DENY_PATHS`.

Tests talk to the shop only through `createApp()` from `src/app.ts` and HTTP requests, so the room needs no types and no source.

Tirion runs there with only `read_slice`, `list_dir`, `grep`, `glob`, `write_file` and `apply_patch` allowed, no subagents and no memory saving.

After the run, `checkLeaks` reads the JSONL event stream and reports a leak if any *successful* tool call named a path outside the room, or if the marker string planted in the target clone's source appears. Denied attempts are counted and logged, not treated as leaks. A leak discards the suite.

## Launching Tirion

`lib/tirion.ts` is the only launcher. It uses Omega's `SubagentSupervisor` with a `FileSubagentSessionStore`, a fixed `supervisorId` and a profile whose timeout is above Tirion's own. The command is a wrapper, `lib/tirion-wrapper.ts`, which starts Tirion in its own process group, records `{pid, startedAt, cwd}` in `worker.json`, streams `--format jsonl` to a transcript file and forwards the exit code. The environment is an allowlist (PATH, HOME, USER, LANG, TMPDIR, TERM, `CLAUDE_CONFIG_DIR` and `ALIBI_*`): no GitHub or SonarQube token. `CLAUDE_CONFIG_DIR` is a folder path, not a token; without it a Claude login outside the default folder cannot be found. `GH_CONFIG_DIR` points at an empty folder.

The answer is read from `--result-file`, never from terminal text. Results: `completed`, `failed`, `timeout` (143), `connection` (75; wait and resume the same session, at most 3 times) or `quota` (the provider's limit was reached, or its service did not take the request). On `quota` it waits 5, 15, then 30 minutes and keeps retrying every 30 until the night ends, logging each wait. An attempt that ends `failed`, or `connection` with no resumes left, with 0 output tokens never got an answer: it waits the same way, at most 12 times in a job. After any such wait the 3 resumes are available again. Waiting does not count against the case's 30 minutes.

When the shift dies unexpectedly, `night.ts` starts it again after a delay that doubles with each death in a row, at most 64 times the first delay. A shift that lived 10 minutes starts the delay again. The planned crash always gets the first delay. After 20 restarts the next death ends the night.

**Verified on this Mac:** killing Tirion's process group does not stop a shell command Tirion started, because that command gets its own group. So clean-up also finds processes whose working folder is inside the run's `rooms/` or `trees/` (`lsof -a -d cwd -Fpn`) and kills them.

## Crash safety

1. The Omega checkpoint is written to a temp file and renamed after every step.
2. A receipt is written after every expensive or outside action, keyed by step name and SHA-256 of its input. A step with a receipt returns it instead of running again.
3. Outside actions look before acting: remote commit before push, open PR before create, draft state before ready.

Shift start, in this order: take the lock (a lock whose process is dead is taken over); kill the worker in `worker.json` if its start time matches, then sweep by working folder; load the docket, never rebuild it; skip cases with a `result.json`; resume the open case from its checkpoint; log `RESUMED case=... next=... skipped=...`.

## The queue

First pass: every docket case, oldest merge first. Then, while time and budget remain: PRs merged since the docket froze (added as new cases and logged), then cross-examination passes over `proven` cases, where a new blind suite looks at boundaries and combinations the earlier suite did not name. A later `broken` replaces an earlier `proven`. A cross-examination is handed out only while the share of the budget spent is not ahead of the share of the night that has passed; first-pass cases, new pull requests and resumed cases are never held back. If there is nothing to do, wait 5 minutes and look again. No new case starts in the last 15 minutes.

`ALIBI_MODELS` picks the model per role, for example `prosecutor=claude-sonnet-5-5,intruder=claude-haiku-5-5`; roles not named use `ALIBI_MODEL`, then Tirion's own default. `ALIBI_MAX_USD` (default 40) caps the summed cost Tirion reports. At the cap the shift finishes cleanly and says so.

## The log

`log.jsonl` has one object per line: `{seq, at, event, case?, step?, message, data?, prev, hash}`. `prev` is the previous line's `hash`, and `hash` is SHA-256 of the line without `hash`. `npm run verify-log -- runs/<id>` checks the chain. After a kill mid-write, a broken last line is cut off and that is logged. `log.md` is the readable copy. A heartbeat is written every 5 minutes.

Events: `RUN_START`, `SHIFT_START`, `RESUMED`, `CASE_START`, `STEP`, `RECEIPT_USED`, `WORKER_START`, `WORKER_END`, `QUOTA_WAIT`, `LEFTOVER_KILLED`, `ROOM_LEAK`, `VERDICT`, `GATE`, `PR_READY`, `SHIFT_DIED`, `PLANNED_CRASH`, `HEARTBEAT`, `BUDGET`, `RUN_END`.

## Core types (`src/types.ts`)

```ts
export type Verdict = "proven" | "broken" | "disputed" | "unproven";
export type BlindRole = "prosecutor" | "intruder";
export interface DocketEntry { pr: number; title: string; mergedAt: string; headSha: string; mergeSha: string; parentSha: string; issue: number | null }
export interface CaseFile extends DocketEntry { caseId: string; pass: number; promise: string; claim: string; diff: string; changedFiles: string[]; apiDoc: string; securityDoc: string }
export interface TamperFlag { kind: "deleted_test" | "skipped_test" | "weakened_assertion" | "hardcoded_answer" | "other"; file: string; quote: string; reason: string; source: "rule" | "agent" }
export interface BlindSuite { role: BlindRole; file: string; sha256: string; code: string; deniedAttempts: number; leak: string | null }
export type TestStatus = "pass" | "fail" | "flaky";
export interface TestOutcome { role: BlindRole; name: string; parent: TestStatus; merge: TestStatus; main: TestStatus; message: string }
export interface WitnessReport { outcomes: TestOutcome[]; error: string | null }
export interface Ruling { role: BlindRole; test: string; decision: "code_wrong" | "test_wrong" | "unclear"; quote: string; reason: string; quoteFound: boolean }
export interface MeaningReport { failsOnParent: number; planted: number; caught: number; meaningful: boolean; reason: string }
export interface GateIssue { rule: string; severity: string; message: string; file: string; line: number | null }
export interface GateResult { status: "green" | "red" | "no_answer"; prNumber: number | null; url: string | null; sha: string; issues: GateIssue[]; conditions: string[] }
export type FixState = "none" | "ready" | "already_fixed" | "failed" | "needs_person";
export interface CaseResult { caseId: string; pr: number; pass: number; title: string; issue: number | null; verdict: Verdict; security: boolean; reason: string; tamper: TamperFlag[]; rulings: Ruling[]; outcomes: TestOutcome[]; meaning: MeaningReport | null; fix: { state: FixState; rounds: number; prUrl: string | null; gate: GateResult["status"] | null; note: string }; rooms: { clean: number; total: number; deniedAttempts: number }; costUsd: number; startedAt: string; finishedAt: string }
```

## Module signatures

Fixed so that parts can be built separately. Tests may inject fakes for every field of `NightContext`.

```ts
// src/context.ts
export interface NightContext {
  paths: RunPaths; log: Logger; env: NodeJS.ProcessEnv;
  target: Target; github: GitHub; sonar: Sonar;
  tirion: (job: TirionJob) => Promise<TirionResult>;
  model: ModelProvider;               // used by the Omega agents
  sleep: (ms: number) => Promise<void>; now: () => Date;
}

// src/lib/target.ts: the clone and its worktrees
export interface Target { repo: string; dir: string; sonarKey: string }
export function prepareTarget(repo: string, paths: RunPaths, log: Logger): Promise<Target>; // clone or fetch, `npm ci` once
export function git(dir: string, args: string[]): Promise<string>;                          // throws on failure
export function freshTree(target: Target, paths: RunPaths, name: string, ref: string, branch?: string): Promise<string>;
   // removes any old tree and branch of that name, adds a worktree, copies node_modules with copy-on-write
export function removeTree(target: Target, paths: RunPaths, name: string): Promise<void>;
export const MARKER_FILE: string;   // untracked file in the clone and every tree, listed in .git/info/exclude

// src/lib/github.ts: every call goes through ALIBI_GH_BIN with argument arrays
export interface MergedPr { number: number; title: string; body: string; mergedAt: string; headSha: string; mergeSha: string; issue: number | null }
export interface OpenPr { number: number; url: string; isDraft: boolean; headSha: string }
export interface GitHub {
  mergedPrs(repo: string): Promise<MergedPr[]>;                 // into main, oldest first, not opened by Alibi (alibi/* branches)
  issue(repo: string, number: number): Promise<{ title: string; body: string }>;
  findOpenPr(repo: string, branch: string): Promise<OpenPr | null>;
  createDraftPr(repo: string, input: { branch: string; title: string; body: string }): Promise<OpenPr>;
  markReady(repo: string, number: number): Promise<void>;
  updateBody(repo: string, number: number, body: string): Promise<void>;
  push(dir: string, repo: string, branch: string): Promise<void>; // only if the remote commit differs; --force-with-lease, and only ever for alibi/* branches
}
export function createGitHub(env: NodeJS.ProcessEnv): GitHub;

// src/lib/sonar.ts: public API, no token
export interface Sonar {
  analysedCommit(key: string, pr: number): Promise<string | null>;
  gate(key: string, pr: number): Promise<{ status: "OK" | "ERROR" | "NONE"; conditions: string[] }>;
  issues(key: string, pr: number): Promise<GateIssue[]>;       // open issues and unreviewed hotspots
}
export function createSonar(baseUrl: string): Sonar;

// roles
export function buildCase(ctx: NightContext, entry: DocketEntry, pass: number): Promise<CaseFile>;      // roles/docket.ts
export function freezeDocket(ctx: NightContext): Promise<DocketEntry[]>;                                // roles/docket.ts
export function buildRoom(ctx: NightContext, file: CaseFile, role: BlindRole): Promise<string>;         // lib/blindroom.ts
export function checkLeaks(transcript: string, room: string, marker: string): { leak: string | null; deniedAttempts: number };
export function writeBlindSuite(ctx: NightContext, file: CaseFile, role: BlindRole, earlier: BlindSuite[]): Promise<BlindSuite & { costUsd: number }>; // roles/blind-writer.ts
export function runWitness(ctx: NightContext, file: CaseFile, suites: BlindSuite[]): Promise<WitnessReport>;       // roles/witness.ts
export function runSuites(tree: string, suites: BlindSuite[], repeats: number): Promise<Map<string, { status: TestStatus; message: string }>>; // roles/witness.ts, key `${role}::${name}`
export function checkMeaning(ctx: NightContext, file: CaseFile, suites: BlindSuite[], report: WitnessReport): Promise<MeaningReport>; // roles/meaning.ts
export function tamperRules(file: CaseFile): TamperFlag[];                                              // roles/tamper.ts
export function tamperAgent(model: string): AgentSpec;  export function tamperInput(file: CaseFile): string;  export function parseTamper(text: string, file: CaseFile): TamperFlag[];
export function judgeAgent(model: string): AgentSpec;   export function judgeInput(file: CaseFile, suites: BlindSuite[], failed: TestOutcome[]): string;  export function parseRulings(text: string, file: CaseFile, failed: TestOutcome[]): Ruling[]; // roles/judge.ts
export function runFixer(ctx: NightContext, file: CaseFile, suites: BlindSuite[], failed: TestOutcome[], round: number, issues: GateIssue[], dropped?: string[]): Promise<{ ok: boolean; sha: string; branch: string; note: string; costUsd: number; conflict: boolean }>; // roles/fixer.ts
export function openDraft(ctx: NightContext, input: { branch: string; dir: string; title: string; body: string }): Promise<OpenPr>; // roles/gatekeeper.ts
export function runGatekeeper(ctx: NightContext, input: { branch: string; dir: string; sha: string; title: string; body: string; lockedTests: Record<string, string> }): Promise<GateResult>; // roles/gatekeeper.ts
export function clerkAgent(model: string): AgentSpec;   export function clerkInput(ledger: Ledger): string;                      // roles/clerk.ts
export function renderReport(ledger: Ledger, words: ClerkWords): string;                                // report/page.ts, one self-contained HTML file
```

`Ledger` (src/types.ts): `{ run: { id, target, startedAt, finishedAt, standIn, commit, canaryHash }, cases: CaseResult[], docket: DocketEntry[], restarts: { at: string; planned: boolean }[], quotaWaitMinutes: number, costUsd: number, longestUntouchedHours: number }`. `ClerkWords`: `{ headline: string; summary: string }`, used only for prose: every number on the page comes from the ledger.

Model answers are JSON inside the reply. Parsers accept a fenced or bare JSON value, ignore unknown fields, and throw a clear error otherwise, which makes the case `unproven`.
