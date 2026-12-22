# Handoff: 22 December, 17:50 IST

The engine is finished on branch `harsh/finish-engine` (pull request 1). If you use Claude Code, tell it: **"Read HANDOFF.md, then docs/DESIGN.md, and continue."**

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

`npm run typecheck` is clean, **458 of 458 tests pass** and `npm run plug-test` passes (Linux, Node 22). SonarQube gate on pull request 1: green, 91.6% coverage on new code.

| Part | State |
|---|---|
| Foundation, roles, Morning Report, one case from start to end | Done, tested with the real Tirion on a throwaway shop |
| Queue, night run, restart, ledger, plug-test | Done, tested the same way |
| Kill and restart | Passes for the shift (`npm run plug-test`). Also checked by hand for the whole program: SIGHUP and SIGKILL during the fixer, then `npm run night -- --run-id <id>` |
| Shop pull requests | 5 of 24 merged, paused (as of 14:45) |
| README | Written. Add the night's results when they exist |

**With the real Tirion** (`npm run plug-test -- --real`, 22 December, 17:45, throwaway shop, stand-in GitHub and SonarQube): every check passed in 4 min 12 s. The shift was killed 10 seconds into a real fix and resumed at the fixer. The broken pull request was found and fixed with one changed line, and the two good ones were `proven`. An earlier run at 17:37 ended with 2 `unproven` and 1 `disputed`, because the throwaway shop's issues did not name their routes. They do now. **Vague issues give weak verdicts**, so expect the same on corner-shop where an issue is vague.

About 1.4 minutes and $0.30 per case, by Tirion's own estimate. Real shop cases will probably take longer.

**The budget can end the night too early.** `ALIBI_MAX_USD` defaults to 40. At $0.30 and 1.4 minutes per case that is about 3 hours, and the rules need 6 in a row. Measure again in the practice run, then set it so that it cannot be reached before the night ends. On a subscription this number is an estimate, not a bill, but check that extra usage is off.

**Not tested yet:** any case on corner-shop, and a real SonarQube gate going red then green there.

**The leftovers test** failed because `runTirion` did not wait for Omega's `sandbox.dispose()`, which kills detached children about 10 ms later. Fixed.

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

**2. Finish the engine.** Done.

**3. Review and merge pull request 1**, then check that CI and the SonarQube gate are green on `main`. A green CI check does not mean a green gate: look at both.

**4. Practice run** on 3 real shop PRs. Measure time and usage per case, then choose how many PRs the night can cover and which model each role uses (`ALIBI_MODELS`).

**5. README:** done. After the night, replace the status note at the top with the results.

**6. Start the night run by 21:30**, with one planned kill after 60 minutes (`--crash-after 60`) and `ALIBI_MAX_USD` set high enough (see above).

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
- **Long check commands end the session.** A full test run now takes about 40 s. Give Tirion the changed test files only, and run the full suite, coverage and plug-test yourself.
- **Tirion can't run `npm install`.** Install packages yourself first.
- **A Claude login outside `~/.claude`** needs `CLAUDE_CONFIG_DIR` exported before `npm run night`. The engine passes it on.
- **Omega is `@future-agi/omega-core`.** Never install anything from `@omega`.
- **Several Tirion sessions at once** use up the 5-hour limit very fast: about 22 points in 8 minutes with four running.
- Never let two sessions edit the same files. Pull before you start, and push when you stop.

## To say openly in the README

- Tirion wrote `src/`, `test/` and the shop. Claude Code (Claude Opus 5.6) wrote the design, the plan, the briefs, `scripts/day-shift/` and small CI edits, and reviewed and tested the work. On 22 December this ran on two laptops with two Claude plans. Add any other AI tool you use.
- Small bugs were planted in the shop on purpose by a script (`scripts/day-shift/plant.mjs`), to measure what Alibi catches.
- One kill during the night is planned, and the log marks it as planned.
