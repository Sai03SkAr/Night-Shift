# Alibi

**Your tests pass. Your quality gate is green. Does the code do what the issue asked?**

Alibi is a night crew of AI agents that checks AI-written pull requests after they are merged. For each one it writes new tests from the issue alone, without seeing the code, and runs them. By morning every pull request has a verdict with a test behind it, and real bugs have a fix waiting for a person to merge.

Built for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) with [Tirion](https://www.tirioncode.com) and [Omega](https://github.com/future-agi/omega).

> **It has worked a full night.** On 22–23 December 2026 it ran for 7.2 hours on 24 real pull requests with nobody touching it. [What happened](#the-night) is below, misses included. The [demo video](demo/alibi-demo.mp4) takes 2 minutes 30 seconds.

## See it recover from a crash

You need Git and Node.js 22.18 or newer, on macOS or Linux. No account or key.

```bash
git clone https://github.com/Sai03SkAr/Night-Shift.git
cd Night-Shift
npm ci
npm run plug-test
```

In under a minute this runs a small night on a throwaway shop, kills the program with `SIGKILL` while a fix is being written, lets it restart, and checks what happened. It should end with `Plug test passed.` Among the checks:

- the case resumes at the fixer, and finished steps do not run again
- the worker and the helper process left behind by the crash are killed
- the broken case has exactly one pull request
- the log's hash chain is intact

This test replaces Tirion, GitHub and SonarQube with stand-ins and prints `STAND-IN MODE`. Everything else is the code a real night runs. With Tirion installed and signed in, `npm run plug-test -- --real` does the same with the real Tirion. It takes about 5 minutes and uses your model plan.

## The night

Alibi ran on [corner-shop](https://github.com/Sai03SkAr/corner-shop), a sample shop whose 24 pull requests were written by an AI and merged. A script had hidden bugs in 6 of them. The list was sealed, and its fingerprint was [published](https://github.com/Sai03SkAr/Night-Shift/commits/main/README.md) before the start.

| | |
|---|---|
| Untouched run | 7.2 hours, 23:57 to 07:11 IST |
| Work and waiting | About 2.2 hours on cases, about 5 hours waiting |
| Checks | 68 cases: every pull request once, then second looks at the ones without a finding |
| Final verdicts | 12 broken, 11 proven, 1 disputed |
| Pull requests with a planted bug | 6 of 6 flagged. 5 of the 6 bugs were pinned down by a test |
| Fixes | 1 passed SonarQube and is [ready for review](https://github.com/Sai03SkAr/corner-shop/pull/55). 11 wait as drafts for a person's decision |
| Crash | 1, planned. It restarted by itself |
| Blind rooms | 136 of 136 clean |
| Cost, as Tirion estimates it | $29.09, on a Claude Pro plan |

Read the [log](runs/2026-12-22-1827-night/log.md), or check it with `npm run verify-log -- runs/2026-12-22-1827-night`. The Morning Report is `runs/2026-12-22-1827-night/report/index.html` ([preview](runs/2026-12-22-1827-night/report/)); download it and open it in a browser. The revealed bug list is [answer-key.json](runs/2026-12-22-1827-night/answer-key.json). In the morning we built the report page again to add that list and tidy the layout. Its figures come from the night's ledger, and the words at the top are the Clerk's own.

**What those numbers do not show:**

- **It was not busy the whole time.** It questioned all 24 pull requests in the first hour. After that it paced its second looks so the budget would last until morning, and checked for new pull requests while it waited. The longest wait was 2 hours 16 minutes.
- **12 broken is not 12 bugs.** One planted bug, a wrong stock number in pull request 24, was still there in every later one. Six of the broken verdicts (28, 30, 32, 34, 42, 48) are that same bug seen again. Alibi says the promise is broken. It cannot yet say which pull request broke it.
- **Pull request 24 itself was first called proven.** Only its fourth look found the bug. The first look did flag the three tests it had switched off.
- **Pull request 26 was called broken for the wrong bug,** the same stock number. No test found its own planted bug, a wrong count in the sales report. Alibi flagged the two tests that had been switched off to hide it.
- **Why 11 fixes are only drafts:** a later pull request had added a test that expects the wrong stock number. No honest fix can pass both that test and the documentation, so Alibi asks a person instead of editing the test.
- **One finding was not planted.** The wishlist route accepts a body above the documented size limit.

### This was the second run

The [first run](runs/2026-12-22-1646-night) started at 22:16 on the same pull requests. It waited out a real plan limit, and its planned crash hit in the middle of a fix, which it resumed. But not one of its fixes got through: a test the Judge had ruled wrong was not deleted, and Alibi had no answer to a test that contradicts the documentation. We repaired both ([pull request 3](https://github.com/Sai03SkAr/Night-Shift/pull/3)), started the second run, and stopped the first about ten minutes later.

So the second run is not a first look: we had seen the first run's verdicts, but not the sealed list. The repair changed how fixes and rulings work. It names no bug and no pull request. In the second run the planned crash hit during a wait, not during work.

## How it works

```
Docket ─► Tamper Scout ─► Prosecutor ─► Intruder ─► Witness ─► all pass ─► do they prove anything? ─► PROVEN / UNPROVEN
                                                       │
                                                  a test fails
                                                       ▼
                                                     Judge ─► promise unclear ─► DISPUTED
                                                       │
                                                  code is wrong
                                                       ▼
                                          Fixer ⇄ Gatekeeper (3 rounds at most) ─► BROKEN, with a fix if one passed
```

If the Judge decides a test was wrong, that test is dropped and the rest are weighed.

| Role | Runs as | Job |
|---|---|---|
| Docket | code | Freezes the list of merged pull requests |
| Tamper Scout | rules and an Omega agent | Looks for tests the pull request deleted, skipped or weakened |
| Prosecutor | Tirion, blind | Writes tests from the issue |
| Intruder | Tirion, blind | Writes attack tests from the shop's `SECURITY.md` |
| Witness | code | Runs the tests on the code before the change, the merged code and today's main, three times each |
| Judge | Omega agent | Decides whether the code or the test is wrong |
| Fixer | Tirion | Repairs the code. It may only touch `src/` |
| Gatekeeper | code | Opens a draft pull request and marks it ready only when SonarQube is green on that exact commit |
| Clerk | Omega agent and code | Writes the Morning Report |

**Tirion** writes the tests and the fixes, and answers for the agents. **Omega** runs each case as a checkpointed workflow. **SonarQube** decides whether a fix may be offered. **Alibi never merges.**

### Why you can trust a verdict

- **The test writer is blind.** It works in a folder that holds the issue and the docs from before the change, with no shell. Afterwards its transcript is checked: if it read anything outside, or a marker hidden in the source appears, its tests are thrown away.
- **Passing is not enough.** At least one test must fail on the code before the change. Where small bugs can be planted in the changed lines, the tests must catch at least one. Otherwise the verdict is `unproven`.
- **Quote or it does not count.** To rule the code wrong, the Judge must quote the promise word for word, and code checks that the quote exists.
- **Numbers come from the ledger,** never from a model.
- **No tokens reach Tirion.** Only the Gatekeeper can push, and only to `alibi/*` branches.

### Why a crash does not matter

Omega's checkpoint is saved after every step. Expensive steps also leave a receipt, so they are not paid for twice. Before it acts on GitHub, Alibi looks at what is already there. On restart it first kills any worker the crash left behind, then resumes the open case. Each log line carries the hash of the line before it, so a later edit shows.

[docs/DESIGN.md](docs/DESIGN.md) has the details.

## Run a real night

You also need the [GitHub CLI](https://cli.github.com), signed in with write access to the target repository, and Tirion, signed in to a model provider. The target needs SonarQube Cloud analysis on its pull requests, and must export `createApp()` from `src/app.ts` like [corner-shop](https://github.com/Sai03SkAr/corner-shop), the sample shop we test on.

```bash
npm run night -- --target owner/repo --hours 8.5
```

| Option | Meaning |
|---|---|
| `--hours 8.5` | How long the night lasts |
| `--limit 3` | Stop after this many cases. Good for a first try |
| `--once` | Stop after one pass over the pull requests |
| `--crash-after 60` | Kill the shift once, on purpose, after 60 minutes |
| `--run-id <id>` | Name a run, or continue one that was stopped |
| `--sonar-key <key>` | SonarQube project key, if it is not `owner_repo` |
| `--canary-hash <sha256>` | Fingerprint of the sealed list of planted bugs |

If the whole program is stopped, continue it with `npm run night -- --run-id <id>`.

| Setting | Meaning |
|---|---|
| `ALIBI_MODEL`, `ALIBI_MODELS` | The model for all roles, or per role: `prosecutor=claude-sonnet-5-5,judge=claude-sonnet-5-5` |
| `ALIBI_PROVIDER_PROFILE` | The Tirion provider profile used with those models. Default `claude-plan` |
| `ALIBI_MAX_USD` | No new work starts once the cost Tirion reports reaches this. Default 40. We measured about $0.30 per small case. Second looks at a pull request are spread over the night, so the budget lasts until the end |
| `ALIBI_DISCORD_WEBHOOK` | Where `npm run report` posts its short message |

Set these in the shell. Alibi does not read a `.env` file. If your Claude login is not in `~/.claude`, also export `CLAUDE_CONFIG_DIR`.

Everything about a run is in `runs/<id>/`: the log (`log.md` to read, `log.jsonl` to check), the ledger, the evidence for each case, and the Morning Report in `report/index.html`.

```bash
npm run verify-log -- runs/<id>   # check the log's hash chain
npm run report -- runs/<id>       # build the report again
```

## Development

```bash
npm run typecheck
npm test
npm run coverage
```

GitHub Actions runs these checks and the SonarQube scan on every pull request. A green check there does not mean the [SonarQube gate](https://sonarcloud.io/project/overview?id=Sai03SkAr_Night-Shift) is green, so look at both.

## Said openly

- **Who wrote what.** Tirion wrote `src/`, `test/`, `scripts/standin/` and the shop. Claude Code (Claude Opus 5.6) wrote the design, the plan, the briefs in `prompts/build/`, this README, `scripts/day-shift/` and small CI edits, and reviewed and tested the work. Tirion ran on Claude models.
- **Bugs are planted on purpose.** A script hides small bugs in some of the shop's pull requests, to measure what Alibi catches and misses. The list stayed sealed until the night ended. Its fingerprint went into this README and the run's records first.
- **One crash is planned.** The overnight run is started with `--crash-after 60`. The log marks that kill as `PLANNED_CRASH`.
- **What it cannot do.** It checks only what the issue and docs promise, so a vague issue gives a weak check. It works on TypeScript apps shaped like the sample shop. A verdict is evidence, not proof that the code has no bugs.

## License

[Apache-2.0](LICENSE)
