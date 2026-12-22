# Alibi: implementation plan

Night Shift Hackathon · written Tue 22 Dec 2026, 08:10 IST · **deadline Wed 23 Dec, 11:59 PM IST**

**Alibi** checks every AI-written pull request merged during the day and asks: does it do what it promised? By morning each PR has a verdict backed by a test anyone can run. Real bugs come with a fix, written by Tirion and passed by SonarQube.

How sure each fact here is:
- **[tested]** I ran it on this Mac today.
- **[docs]** I read it today in the official docs or on the hackathon page.
- **[check]** Not proven yet. It has a test in section 4.

---

## 1. The plan in one minute

1. **Start the long run tonight at 21:30.** Everything else is arranged around that.
2. **Build one thin path first**: one PR, all the way from GitHub to a verdict, by 14:00. Then widen it.
3. **Tirion must write the project code.** Rule 03 requires it and 25 points depend on it. Claude can plan, review and explain, and must be listed in the README.
4. **Use two repos**: `Night-Shift` holds Alibi, and a small shop app is the code Alibi checks.
5. **Security testing goes in as an "Intruder" role** inside the same flow, not as a separate product.

---

## 2. What had to change from the idea document

The idea is strong and stays. These details would have failed or cost points.

| # | Idea document | What I found | Plan |
|---|---|---|---|
| 1 | Push a branch, read the gate, then open a PR | Automatic analysis does not cover non-PR branches, and the Free plan covers only main and PRs into main [docs] | Open a **draft PR** as a holding cell. It becomes "ready" only when the gate is green on that exact commit |
| 2 | A killed run simply resumes | Omega resumed correctly, **but the worker it had started survived `kill -9` and kept writing files** [tested] | On restart, kill the leftover worker group first, then resume (section 7) |
| 3 | The blind room is a folder without the code | Tirion's sandbox leaves **reading open** across the disk [docs] | Block shell and outside reads, then check the transcript for leaks (section 6) |
| 4 | `.d.ts` files are safe to show | They leak comments and constants: `TAX_RATE = 0.18` came straight through [tested] | Strip comments and widen constants to plain types |
| 5 | Tests pass, so the PR is proven | A test that also passes on the code *before* the PR says nothing about the PR | Run the tests on the parent commit too. At least one must fail there |
| 6 | Fix at the merge commit | Main may have moved on by night | Reproduce the bug on today's main before fixing |
| 7 | One proof PR per proven change | Nobody wants 20 extra PRs in the morning | One bundled proof PR per night |
| 8 | About 40 PRs | Too many to create with 14 hours left before the run | **24 PRs**, with 16 as the minimum |
| 9 | Ollama as a cheap fallback | This Mac has 18 GB of memory, tight for a capable coding model plus tests | Use a hosted model |
| 10 | "No one checks behaviour against intent" | Sonar's own Gitar has *Functional Validation*, which checks a PR against its linked issue (Enterprise plan) [docs] | Never claim to be first. Say: "**Alibi doesn't give an opinion, it gives a test you can run**" |
| 11 | Tirion's built-in SonarQube checks (Vortex) are on | Vortex is a paid add-on, and the Free and open-source plans don't list it [docs] | Use it if the event provides it. The gate never depends on it |

### Rules your guide PDF did not capture [docs]

- The repo needs an **open-source licence**. `Night-Shift` is currently **private and empty**, so it must be made public.
- Main must pass **"the event's SonarQube quality gate"**, which you may not change or weaken. Our decision is in section 15.
- **Faked logs, staged demos or recycled projects mean disqualification.** Planted bugs must be openly declared.
- For top finalists, **the judges run the pull-the-plug test themselves**, so it must work on their machine.
- The page recommends **cookbook recipe 52** for running a coding agent as a worker. We use it.

---

## 3. What we build

### The crew

| Role | Runs as | Job | Hands over |
|---|---|---|---|
| **Docket** | plain code | Collects merged PRs and freezes the list | Case file: issue text, PR text, commits, diff |
| **Tamper Scout** | rules, then Omega agent | Looks for weakened tests in the PR | Flags, each quoting real diff lines |
| **Prosecutor** | Tirion, blind | Writes tests from the promise only | Locked test file |
| **Intruder** (security) | Tirion, blind | Writes break-in tests from the security policy | Locked test file |
| **Witness** | plain code | Runs the tests on the parent, the merge commit and today's main | Pass/fail table |
| **Judge** | Omega agent | Decides: code wrong, test wrong or promise unclear | Ruling that quotes the issue |
| **Fixer** | Tirion | Repairs the code; cannot touch the tests | A commit |
| **Gatekeeper** | plain code | Pushes, reads SonarQube, sends failures back | PR marked ready, or a failure note |
| **Clerk** | Omega agent plus code | Writes the Morning Report | Web page and Discord message |

Tirion writes every line of code that ships. Omega agents do the reasoning and hand-offs. Plain code makes every decision that must not be talked around.

### Flow for one PR

```
Docket
  ├─ Tamper Scout ─────────────┐
  └─ Prosecutor → Intruder ────┤
                               ▼
                            Witness ── all pass, and proven meaningful ─► PROVEN
                               │ failures
                               ▼
                             Judge ── promise unclear ─► DISPUTED
                               │   └─ test wrong ─► Prosecutor (once)
                               │ code wrong
                               ▼
                       Fixer ⇄ Gatekeeper (max 3 rounds) ─► BROKEN, fix ready
```

### Verdicts

| Verdict | Meaning |
|---|---|
| **Proven** | All blind tests pass, and at least one fails without the PR |
| **Broken** | A blind test fails and the Judge quoted the promise it breaks. Tagged `security` if the Intruder found it |
| **Disputed** | The issue can fairly be read two ways, so a person decides |
| **Unproven** | Alibi could not finish: time, budget or an error. Never hidden |
| **Tampered** (flag) | The PR weakened its own tests. Can appear beside any verdict |

"Unproven" is new. Without it, a timeout would have to be passed off as something else.

### Security testing (your teammate's request)

A security test needs to know what "wrong" means. So the shop repo gets a short `SECURITY.md` of standing promises that **every** PR makes:

1. A customer can read or change only their own orders.
2. Prices and totals are never taken from the client.
3. User text is never run as a query, path or code.
4. Admin routes refuse non-admins.
5. Errors never reveal secrets or stack traces.
6. Bad or huge input gets a 4xx, never a crash.

The Intruder turns the relevant promises into real attack tests: read another user's order, send a negative quantity, try `../` in a file name. A finding counts only if the attack **works**, and a fix counts only if the same attack then **fails**. SonarQube's security issues and `npm audit` are added to the report as supporting evidence.

**Limits:** it attacks only our own shop app, in-process, on this computer. It never touches a live site or anyone else's code. We don't add ZAP, Semgrep or other scanners, because they would dilute the Tirion and SonarQube story.

### The code Alibi checks: `corner-shop`

A small TypeScript shop API, about 8 modules: cart, pricing, coupons, stock, orders, refunds, accounts, reports.

- Hono for routes, so tests call the app without opening a port. Vitest with coverage. In-memory storage.
- `API.md` lists every route. Routes don't show up in `.d.ts` files, so the blind roles need it.
- 24 issues, each with 2 to 4 clear acceptance points. Tirion implements each one as its own PR.
- It is a **separate repo and SonarQube project**, so planted bugs never sit in the repo that is judged.

### Planted cases ("canaries")

Six of the 24 PRs carry a known fault: 2 do the wrong thing, 1 hard-codes an answer, 2 weaken their own tests, 1 has a security hole.

- One teammate plants them and **does not tell** whoever tunes the prompts.
- The answer key stays outside both repos. Its SHA-256 goes into the first log line before the run and the key is published afterwards, which proves it wasn't edited.
- Good canaries pass SonarQube **and** their own tests. That gap is exactly what Alibi exists to catch.
- Report counts ("5 of 6"), not percentages. Six is a small sample.

---

## 4. Prove these first (08:30 to 10:00)

Don't build on anything below until it passes.

| # | Check | How | If it fails |
|---|---|---|---|
| T1 | Tirion runs from a script | `tirion --prompt "say hi" --result-file r.json` | Nothing works without this. Go to Discord at once |
| T2 | The model lasts all night | Read your provider's limits; run 5 prompts in a row | Add a second provider as fallback |
| T3 | Killing the process group stops Tirion fully | Start a long task, kill the group, watch the files for 30 s | Use a fresh worktree for every attempt |
| T4 | A killed session reopens | Same command again with `--session-id X --resume-existing` | Restart that one step from a clean worktree |
| T5 | The blind room holds | Ask Tirion to read a file outside it | Run the blind roles in a Docker container |
| T6 | The gate shows on a PR | Open a tiny PR, then call the API in section 8 | Check the token and project key |
| T7 | Vortex is available | `tirion vortex status` | Skip it. Say so in the feedback form |

**Already proven [tested]:** `@future-agi/omega-core` 1.9.0 installs on this Mac and exports every piece we need. A workflow killed with `kill -9` during step 3 resumed at step 3, and steps 1 and 2 did not run again. SonarQube's public API returns both the gate status **and the commit it analysed** for each PR.

---

## 5. Repo layout (`Night-Shift`)

```
src/
  night.ts             starts the shift, restarts it after a crash, stops on time
  case.ts              the Omega workflow for one PR
  roles/               docket, tamper, prosecutor, intruder, witness,
                       judge, fixer, gatekeeper, clerk
  lib/tirion.ts        the only place that launches Tirion
  lib/blindroom.ts     builds the room and checks for leaks
  lib/sonar.ts         gate status and issues for one PR and commit
  lib/github.ts        find-or-create for branches and PRs
  lib/receipts.ts      saved results for each finished action
  lib/log.ts           log.jsonl and log.md
prompts/               one file per role
test/                  unit tests plus the kill test
runs/<date>/           log, ledger, report (committed after the run)
.github/workflows/ci.yml
README.md  LICENSE  .env.example  sonar-project.properties
```

Dependencies: `@future-agi/omega-core`, plus TypeScript and Vitest for development. Never install from the `@omega` scope: Omega's own examples import that name, so **change it to `@future-agi/omega-core`** when copying.

---

## 6. The blind room

The main claim is that the test writer never saw the code. Make that checkable.

**Build it.** A new folder outside every repo, with no `.git`, holding only:
- `PROMISE.md`: the issue text. The PR description goes in a separate section marked "author's claim", because the author wrote it and it may describe the code.
- `API.md`, `SECURITY.md` and the cleaned `.d.ts` files.
- One example test showing only the import style.

**Lock it.** Tirion runs with the shell and subagents disabled (`--deny-tool`, `--no-subagents`), `--no-memory-auto-save`, and deny rules for `Read` and `Search` on both repo paths. Take exact tool names from `tirion permissions tools`.

**Check it.** Two tests after every run:
1. Export the session (`TIRION_SESSION_EXPORT_FILE`) and fail if any tool call touched a path outside the room.
2. Put a random marker comment in the real source. If it ever appears in the transcript, the room leaked.

A leak discards the tests and the case becomes **Unproven**. The report shows "Blind room: 24 of 24 clean", or whatever the real number is.

**Lock the tests.** Save the SHA-256 of each test file. Fixer output is rejected if a hash changes, or if it touches tests, `package.json`, CI or Sonar settings.

---

## 7. Crash safety (25 points, and the judges will test it)

**Three layers:**

1. **Omega checkpoint** after every step, written to a temp file and renamed, as in recipe 39.
2. **Receipts.** Before an expensive or outside action, look for `receipts/<pr>/<step>-<input hash>.json`. If it exists, use it. This covers a crash *after* Tirion finished but *before* Omega saved.
3. **Look before acting.** Compare the remote branch's commit before pushing. Search for an open PR with the same head branch before creating one.

**Restart order. It matters:**

1. Take a lock so two shifts can't run together.
2. Read `worker.json` (process group and start time). If that worker is still alive, kill the whole group. Check the start time so we never kill an unrelated process.
3. Load the frozen PR list; never rebuild it.
4. Skip finished cases and resume the open one from its checkpoint.
5. Log `RESUMED pr=12 step=fixer skipped=11`.

**Launching Tirion:** Omega's `SubagentSupervisor` (recipe 52) starts a small wrapper, which records its process ID and then runs:

```
tirion --prompt @brief.md --cd <worktree> --session-id alibi-<pr>-<role>-<round> \
  --resume-existing --result-file result.json --timeout 900
```

- Set the supervisor's time limit above 900 s. **Its default is 120 s** and would cut Tirion off.
- Read the answer from `result.json`, never from the terminal output.
- Exit 0: check `outcome.status`. Exit 75: the connection dropped, so wait and resume. 143: out of time.
- Tirion gets **no GitHub or Sonar token**. Only the Gatekeeper can push.

**Crash during the night, on purpose.** The parent process restarts the worker if it dies. About 1 hour in, a scheduled `SIGKILL` hits it once. Nobody touches anything, the log shows a real recovery, and more than 6 unbroken hours still follow. Declare it in the README.

**`npm run plug-test` for the judges.** Runs a 3-PR sample, kills it mid-Fixer, restarts, and prints what was skipped, what resumed and how many PRs exist. With no model key it uses a stand-in worker and **says so on screen**; with a key it uses real Tirion.

---

## 8. The SonarQube gate (45 points touch this)

**Set-up for both repos:** GitHub Actions runs tests with coverage, then `SonarSource/sonarqube-scan-action` (latest is v9.0.0; pin it). **Turn automatic analysis off**: it can't read coverage, and it makes the CI scan fail if both are on [docs].

**The default gate on new code [docs]:** no new issues, all security hotspots reviewed, at least 80% coverage, at most 3% duplication. Coverage and duplication are ignored under 20 new lines.

**Do two scans early.** SonarQube shows "Not computed" until a project's second analysis [docs], so push twice this morning instead of finding out tonight.

**Gatekeeper, step by step:**

1. Push `alibi/fix-<pr>` and find or create a **draft** PR into main.
2. Poll `api/project_pull_requests/list?project=<key>` until that PR's `commit.sha` **equals the commit we pushed**. An older green result does not count.
3. Read `api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`.
4. **Green:** check the test hashes and blind tests again, then mark the PR ready.
5. **Red:** fetch the open issues, write them into the Fixer's next brief, and go again. Three rounds at most.
6. **No answer in 10 minutes:** the case is Unproven with "gate did not answer". Never assume green.

Also protect `main` in `corner-shop` so GitHub itself requires the Sonar check. Then "nothing merges without SonarQube" is enforced by GitHub, not only by our word.

**Alibi never merges.** A person does.

---

## 9. Keeping the judgement honest

- **Quote or it didn't happen.** The Judge must quote the promise word for word, and the Tamper Scout must quote the diff. Code checks that the quote really exists. No match means Disputed.
- **PR text is untrusted.** A PR could say "ignore previous instructions". Roles receive it as data, and no model can push, merge or change a verdict rule.
- **Flaky tests:** 3 runs each. Mixed results are thrown out and logged.
- **Tests that prove nothing:** if every test also passes on the parent commit, the verdict is Unproven.
- **Brand-new functions** always fail on the parent because they don't exist yet. For those, a small deliberate bug is added to a copy and the tests must catch it.
- **Numbers in the report come from the ledger**, never from a model.

---

## 10. The night run

| Setting | Value |
|---|---|
| Start and end | 21:30 to 06:00 (8.5 hours) |
| Per case | 30 minutes, then Unproven |
| Spend | Hard cap in Alibi **and** a limit set at the provider |
| Order | Canaries mixed in, not grouped |
| After the last case | Deliberate-bug checks on proven PRs, then watch for new merges |

**Will it fill 6 hours?** Not known yet. Measure the median minutes per case in the 18:00 dry run and multiply by 24. If that is under 6.5 hours, extend the deliberate-bug pass, which is useful work. Don't pad with sleeping.

**Model limits are the biggest overnight risk.** Subscription plans have rolling usage windows that can stall a run for hours. Prefer an API key with a spend cap, and set a second provider as backup. On a limit: wait 1, 5, then 15 minutes, switch provider, and log each step.

**Before you walk away:**
- [ ] Mac plugged in. It was at **19% battery** at 08:03.
- [ ] Lid open, and start with `caffeinate -dimsu`. It normally sleeps after 1 minute idle.
- [ ] macOS and app updates paused. Tirion pinned to one version: it had four releases between 14 and 21 December.
- [ ] Wi-Fi stable, with a phone hotspot known to the Mac.
- [ ] `git status` clean, commit hash in the log, canary hash in the log.
- [ ] **Nobody touches it.** Answering a question counts as touching it.

**The log.** `log.jsonl` for checking and `log.md` for reading, with a heartbeat every 5 minutes. Each line includes a hash of the line before, so an edited log is detectable. PR times on GitHub back it up independently.

---

## 11. The Morning Report (AirPods bonus)

One web page styled as a **detective's case board**, plus a 6-line Discord message linking to it.

1. **Needs you**, first and short: each item has the promise, what really happens and one link.
2. **Case cards**: verdict stamp, the quoted promise and the command that reproduces it.
3. **My own alibi**: canaries caught *and missed*, false alarms, restarts, unfinished cases, blind-room leaks, cost.

Judges want clear, useful, honest and fun. The jokes come from the layout and stamps; the facts stay plain. Lead the demo with something it got **wrong**.

---

## 12. Schedule

Two people assumed: **A** builds the engine, **B** builds the shop, the gate and the report. With more people, split B.

### Tuesday 22 December

| Time | A | B | Done when |
|---|---|---|---|
| 08:30 | Install Tirion, connect a model, T1 to T5 | Make repo public, add licence, SonarQube, T6 | All checks have an answer |
| 10:00 | Scaffold with the starter prompt | `corner-shop` base app, CI, gate | Both gates green |
| 11:00 | Docket, blind room, Prosecutor, Witness | Write 24 issues, start the day shift | First blind tests run |
| **14:00** | **One real PR gets a verdict** | 8 or more PRs merged | **Checkpoint 1** |
| 14:00 | Judge, Fixer, receipts, restart order | Gatekeeper, Tamper Scout, canaries | |
| 17:00 | Kill test passes | Red gate goes back to Fixer and turns green | **Checkpoint 2** |
| 18:00 | Dry run on 3 PRs, measure time | Intruder, Clerk, report page | Minutes per case known |
| 20:00 | **Feature freeze.** Fix only | README draft; film Tirion at work | Gate green on main |
| **21:30** | **Start the run. Walk away** | | Log is ticking |

**Film Tirion building all day.** It is required in the video and can't be recreated honestly afterwards.

### Wednesday 23 December

| Time | Work |
|---|---|
| 06:30 | Read the log **before** touching anything. Publish the canary key |
| 08:00 | Good run: continue. Bad run: fix and restart **by 10:00** |
| 09:00 | Film the live kill test and the report |
| 12:00 | Edit the video, finish the README, commit `runs/` |
| 15:00 | Feedback form, X and LinkedIn posts, star Omega |
| **17:00** | **Submit** |
| 23:59 | Deadline |

A 6-hour run started after **17:59** on the 23rd can't finish in time. Treat **14:00** as the real limit.

### If you fall behind, cut in this order

1. Deliberate-bug pass, except for brand-new functions
2. Case board styling (keep a plain page)
3. Tamper Scout's model half (keep the rules)
4. Intruder on every PR (run it only on PRs that touch routes)
5. 24 PRs down to 16

**Never cut:** the draft-PR gate, checkpoints and receipts, killing the leftover worker, or the blind-room check.

---

## 13. Prompts to paste into Tirion

Use Plan mode first, then Build. One prompt per commit. Run `/review` before each push.

**1. Scaffold**
> Create a new Node.js TypeScript project for an Omega agent team. Install @future-agi/omega-core from npm (never install anything from the @omega scope; the cookbook imports @omega/core, so rewrite those imports). Use github.com/future-agi/omega as the reference, especially cookbook 39 and 52. Set up Vitest with lcov coverage, strict TypeScript, an Apache-2.0 LICENSE, .env.example, and a GitHub Actions workflow that runs tests with coverage and then SonarSource/sonarqube-scan-action. Plan first, then build, and keep the SonarQube checks passing.

**2. Crash-safe case**
> Build src/case.ts: an Omega workflow for one pull request with stub steps docket, prosecutor, witness, judge, fixer, gatekeeper. Save a checkpoint after every step with a temp file and rename. Add src/lib/receipts.ts so a finished step is never repeated, keyed by a hash of its input. Write a test that starts it in a child process, sends SIGKILL during fixer, restarts it, and asserts that earlier steps ran exactly once.

**3. Tirion launcher**
> Build src/lib/tirion.ts using Omega's SubagentSupervisor and createShellSubagentProfile. It runs a wrapper that records its process group and start time in worker.json, then runs `tirion --prompt`. Read the answer from --result-file. Handle exit codes 0, 1, 75 and 143. Set the supervisor timeout above Tirion's own. On startup, kill a leftover worker group only if its start time matches. Test it with a fake worker that ignores its parent's death.

**4. Blind room**
> Build src/lib/blindroom.ts. Given a commit and a case file, create a folder outside the repo with PROMISE.md, API.md, SECURITY.md and .d.ts files with comments removed and literal constants widened to their base types. Then add checkLeaks(transcript), which fails if any tool call used a path outside the room or if a marker string appears. Test both failures.

**5. Gatekeeper**
> Build src/roles/gatekeeper.ts. Push the branch only if the remote commit differs. Find or create one draft PR. Wait until SonarQube reports that PR with exactly our commit SHA, then read the quality gate. Green: re-check test hashes and mark ready. Red: return the open issues. Timeout: return "no answer", never green. Test with a fake API: stale commit, red then green, timeout, and a crash between push and PR creation.

Write the remaining roles the same way: input, output, the rule code must enforce, and the failures to test.

---

## 14. Demo video (3:00 maximum, aim for 2:50)

| Time | On screen |
|---|---|
| 0:00 | A PR with green tests and a green gate that is still wrong. "Everything says yes. It's lying." |
| 0:15 | What Alibi is, in one sentence, with Sonar's 96% / 48% figure |
| 0:25 | Tirion building Alibi; SonarQube finds an issue and Tirion fixes it |
| 0:50 | The blind room's contents, the failing test, the Judge's quote |
| 1:15 | The gate goes red, issues go back to Tirion, the gate goes green, the PR is ready |
| 1:40 | An Intruder attack that works, then fails after the fix |
| 1:55 | `kill -9`, restart, earlier work skipped, still one PR |
| 2:20 | The night log across 6+ hours, with its own crash and recovery |
| 2:35 | Morning Report, ending on what Alibi **missed** |

Use real footage only. If the gate never went red during the night, show a real red gate from development and say so.

---

## 15. Decisions on the unclear rules

The rules leave three points open. We decided them ourselves instead of asking. These are our reading, not the organisers' answer.

| Question | Decision | Why |
|---|---|---|
| Which gate is "the event's SonarQube quality gate"? | Leave the project on SonarQube's default gate and never edit it. Hold our own code to the stricter *Sonar way for agentic AI* limits too: no new security or reliability issues, no new medium or higher maintainability issues, at least 80% coverage, at most 3% duplication | Passes under either reading, and nobody can say we changed the gate |
| Do we get Vortex? | Assume no. Run `tirion vortex status` once; if it is ready, switch it on as a bonus | Nothing in Alibi depends on it |
| Is a pre-scheduled crash allowed in the 6-hour run? | Yes, one, at about 22:30 | Nobody touches it, the hackathon page's own sample log shows a stop and recovery, and about 7.5 unbroken hours still follow. Declared in the README |

---

## 16. How this earns the points

| Points | Criterion | Our evidence |
|---|---|---|
| 25 | Tirion and SonarQube | Tirion commits all day, issues fixed on camera, gate green with real coverage |
| 25 | Omega | Nine clear roles, checkpoints plus receipts, a recovery in the log, a test judges can run |
| 20 | Working together | "Best" tier: Tirion writes every change, GitHub blocks anything SonarQube hasn't passed |
| 20 | Would a team leave it on? | Never merges, one proof PR, spend cap, admits what it couldn't prove |
| 10 | Video | Opens with the problem, shows every required item |

## 17. Submission checklist

- [ ] Every teammate registered on WeMakeDevs
- [ ] `Night-Shift` public, licensed, no secrets in its history
- [ ] README: what it does, how to run it, every AI tool used (**including Claude**), planted canaries and scheduled crash declared
- [ ] SonarQube project link, gate green on main
- [ ] `runs/` log covering 6+ hours
- [ ] `npm run plug-test` works from a fresh clone
- [ ] Video of 3:00 or less, opened in a private window to check access
- [ ] Feedback form sent
- [ ] X and LinkedIn posts tagging Sonar, Future AGI and WeMakeDevs
- [ ] Omega starred

## 18. Not verified yet

- Tirion is not installed here, so its behaviour comes from its docs. T1 to T7 cover this.
- Time and cost per PR are unknown until the 18:00 dry run.
- The "30% of runs" METR figure in the idea document was not rechecked. Check it or leave it out. Sonar's 96% / 48% figure is confirmed.

## Sources

[Hackathon page](https://www.wemakedevs.org/hackathons/nightshift) · [Rules](https://www.wemakedevs.org/hackathons/nightshift/rules) · [Tirion headless](https://www.tirioncode.com/reference/automate/headless/) · [Tirion sandbox](https://www.tirioncode.com/docs/sandbox/) · [Tirion and SonarQube](https://www.tirioncode.com/docs/vortex/) · [Omega recipe 39](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow) · [Omega recipe 52](https://github.com/future-agi/omega/tree/main/examples/cookbook/52-supervise-cli-subagents) · [SonarQube automatic analysis](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/automatic-analysis) · [SonarQube plans](https://docs.sonarsource.com/sonarqube-cloud/administering-sonarcloud/managing-subscription/subscription-plans) · [Quality gates](https://docs.sonarsource.com/sonarqube-cloud/standards/managing-quality-gates/introduction-to-quality-gates) · [Gitar Functional Validation](https://www.sonarsource.com/resources/library/how-to-verify-ai-generated-code-before-it-merges/) · [Sonar 96% / 48%](https://www.sonarsource.com/company/press-releases/sonar-data-reveals-critical-verification-gap-in-ai-coding/) · [Tests written from requirements, study](https://arxiv.org/abs/2607.10277)
