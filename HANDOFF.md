# Handoff: 22 December, 14:45 IST

Sai's Claude limit is nearly used up until **18:00**. This is everything needed to carry on from another laptop. If you use Claude Code, tell it: **"Read HANDOFF.md, then docs/DESIGN.md, and continue."**

## What we are building

**Alibi** checks pull requests that AI wrote and that were already merged. For each one it:

1. writes tests from the promise (the issue) without seeing the code, in a "blind room"
2. runs them against the merged code
3. lets a Judge decide whether a failing test or the code is wrong
4. has Tirion fix real bugs on a draft PR, which is marked ready only when SonarQube is green

It never merges. It runs overnight on our sample shop, [corner-shop](https://github.com/Sai03SkAr/corner-shop), survives being killed, and writes a Morning Report.

- [docs/DESIGN.md](docs/DESIGN.md): how it works. **The code must follow this.**
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): the full plan. Section 15 has the decisions. The design is newer where they differ.
- [PARTNER_GUIDE.md](PARTNER_GUIDE.md): laptop setup and the hackathon rules.

## Where it stands

`npm run typecheck` is clean. **320 of 321 tests pass** on Sai's Mac (Node 26).

| Part | State |
|---|---|
| Foundation: launcher, log, receipts, clean-up (`src/lib`) | Done, 1 failing test (below) |
| Blind-test writers, witness, planted-bug check (`src/roles`) | Done, tested with a fake Tirion |
| Tamper scout, Judge, Fixer, Gatekeeper (`src/roles`) | Done, tested with a fake Tirion |
| Morning Report (`src/report.ts`) | Done, looked at in a browser with sample data |
| One case from start to end (`src/case.ts`, `src/case/`) | Written, **no tests yet** |
| Queue, night run, restart, ledger, plug-test | **Not started** |
| Shop pull requests | 5 of 24 merged, paused |
| SonarQube Cloud | Set up for both repos, no secret needed |
| CI on this repo | Runs on Linux with Node 22. Check the latest result with `gh run list -L 1` |
| README | Not written |

**Not tested yet:** any case with the real Tirion, a real kill and restart, a gate going red then green, and how much usage one case costs.

**The failing test:** `test/leftovers.test.ts`, "kills a detached child". The clean-up works on a real process, but in the test the child disappears before the clean-up runs. The cause is not known yet. The same test passes on GitHub (Linux, Node 22).

## What to do next, in order

**1. Set up** (details in the partner guide): `npm install`, `npm test`, then sign Tirion in to your own Claude plan. Tirion uses it through Claude Code. The config that works on Sai's Mac, in `~/.tirion/config/user-settings.toml`:

```toml
[provider_profiles.claude-plan]
service = "claude_code"

[model_profiles.sonnet]
provider_profile = "claude-plan"
base_model = "claude-sonnet-5-5"

[roles]
build = "sonnet"
```

If the file already has settings, add these to it. Versions used: Tirion 0.6.0.998, Claude Code 2.1.352.

**2. Finish the engine.** The brief is ready. From the repo folder:

```bash
cat prompts/build/00-rules.md prompts/build/07-finish-engine.md > /tmp/engine.md
```

```bash
tirion --prompt @/tmp/engine.md --cd . --session-id engine --resume-existing --timeout 3600 --result-file /tmp/engine.json
```

If it stops early, run it again with the prompt `"Continue and finish the brief. No background task is running."`

**3. Check it:** `npm run typecheck`, `npm test`, `npm run plug-test` (it kills the program halfway and checks that it carries on), then CI green on GitHub.

**4. Practice run** on 3 real shop PRs. Measure time and usage per case, then choose how many PRs the night can cover and which model each role uses (`ALIBI_MODELS`).

**5. README:** what it does, how to run it, and the honest list below.

**6. Start the night run by 21:30**, with one planned kill after 60 minutes (`--crash-after 60`).

## What must stay on Sai's Mac

- **The shop pull requests.** The sealed list of planted bugs and the progress file are only there. Don't run `scripts/day-shift/run.py` elsewhere: it would create every issue again.
- **The night run, by default.** Running it elsewhere needs write access to `corner-shop`, which only Sai has now.

To resume the shop on Sai's Mac after 18:00, from the Night Shift folder:

```bash
rm ~/.alibi-key/pause && nohup python3 scripts/day-shift/run.py shift > ~/.alibi-key/day.log 2>&1 &
```

When all are merged, `python3 scripts/day-shift/run.py seal` prints the code for `--canary-hash`.

## Rules that can disqualify us

1. **Tirion writes the project code.** Use Claude Code to write briefs, review and test, not to write `src/`.
2. **Never look for the planted bugs** before the night run ends. Don't open `~/.alibi-key` and don't hunt through shop PRs. Tell your AI this too.
3. **Nothing faked.** If something fails, we say so.
4. **No secrets in the repo.** Don't weaken the SonarQube gate.
5. **Spend no money.** Only plans we already have.

## Traps we already hit

- **Passing here doesn't mean passing on GitHub.** GitHub uses Linux and Node 22. After every push, look at the check.
- **"Claude Code stopped before it answered":** not a network problem. A command that takes over 2 minutes, or touches a `.env*` file, becomes a background task and the session dies. Resume it and tell it not to wait. The house rules in `prompts/build/00-rules.md` prevent this.
- **Tirion can't run `npm install`.** Install packages yourself first.
- **Omega is `@future-agi/omega-core`.** Never install anything from `@omega`.
- **Several Tirion sessions at once** use up the 5-hour limit very fast: about 22 points in 8 minutes with four running.
- Never let two sessions edit the same files. Pull before you start, and push when you stop.

## To say openly in the README

- Tirion wrote `src/`, `test/` and the shop. Claude Code (Claude Opus 5.6) wrote the design, the plan, the briefs, `scripts/day-shift/` and small CI edits, and reviewed the work. Add any other AI tool you use.
- Small bugs were planted in the shop on purpose by a script (`scripts/day-shift/plant.mjs`), to measure what Alibi catches.
- One kill during the night is planned, and the log marks it as planned.
