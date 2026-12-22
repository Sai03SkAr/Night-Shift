# Handoff: 22 December, 21:50 IST

The engine, the README and the demo clips are finished. Pull request 2 (branch `sai/provider-waits`) contains pull request 1 and two later changes. **Continue at "What to do next".** If you use Claude Code, tell it: **"Read HANDOFF.md, then docs/DESIGN.md, and continue."**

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

On the Mac: `npm run typecheck` is clean, **482 of 482 tests pass**, and `npm run plug-test` passes, also with `--real` (313 s, 22 December, 21:43). On GitHub: CI and the SonarQube gate on pull request 2 are green, 91.9% coverage on new code.

| Part | State |
|---|---|
| Foundation, roles, Morning Report, one case from start to end | Done, tested with the real Tirion on a throwaway shop |
| Queue, night run, restart, ledger, plug-test | Done, tested the same way |
| Kill and restart | Passes for the shift (`npm run plug-test`). Also checked by hand for the whole program: SIGHUP and SIGKILL during the fixer, then `npm run night -- --run-id <id>` |
| Shop pull requests | 11 of 24 merged at 21:40, still running |
| Practice run on corner-shop | Done: pull requests 2, 4 and 7, all `proven`, in [runs/practice](runs/practice) |
| Plan limit or outage | Alibi waits and tries again. Tested with a stand-in, not with a real used-up plan |
| Demo clips | In [demo/](demo/README.md): Tirion building, and the kill-and-restart test. The final video is not made |
| README | Written. Add the night's results when they exist |

**With the real Tirion** (`npm run plug-test -- --real`, 22 December, 17:45, throwaway shop, stand-in GitHub and SonarQube): every check passed in 4 min 12 s. The shift was killed 10 seconds into a real fix and resumed at the fixer. The broken pull request was found and fixed with one changed line, and the two good ones were `proven`. An earlier run at 17:37 ended with 2 `unproven` and 1 `disputed`, because the throwaway shop's issues did not name their routes. They do now. **Vague issues give weak verdicts**, so expect the same on corner-shop where an issue is vague.

About 1.4 minutes and $0.30 per case, by Tirion's own estimate. Real shop cases will probably take longer.

On corner-shop (practice run, before the two later changes): 79 to 112 seconds and about $0.32 per case.

**The budget lasts the night.** Second looks at a pull request (cross-examinations) wait while the share of the budget spent is ahead of the share of the night that has passed. First looks are never held back. On a subscription the dollar figure is an estimate, not a bill, but check that extra usage is off.

**Not tested yet:** a broken case on corner-shop, so also no real fix pull request or real SonarQube gate on one.

**The leftovers test** failed because `runTirion` did not wait for Omega's `sandbox.dispose()`, which kills detached children about 10 ms later. Fixed.

## What to do next, in order

All of this is on Sai's Mac.

**1. Merge pull request 2.** It contains pull request 1. Then check that CI **and** the SonarQube gate are green on `main`. A green CI check does not mean a green gate.

**2. Test on the Mac.** Done, see above.

**3. Finish the shop's pull requests.** From the Night Shift folder:

```bash
rm ~/.alibi-key/pause && nohup python3 scripts/day-shift/run.py shift > ~/.alibi-key/day.log 2>&1 &
```

When all are merged, this prints the code for `--canary-hash`:

```bash
python3 scripts/day-shift/run.py seal
```

The plan's minimum is 16 pull requests. If time runs short, run `touch ~/.alibi-key/pause`, wait until the current one is merged, then seal. The list then holds only the bugs merged so far, so don't merge more shop pull requests after sealing.

**4. Practice run.** Done.

**5. Budget.** `ALIBI_MAX_USD=30`, all roles on Sonnet. This is a choice, not a measurement: it should leave part of the plan's weekly limit for the morning.

**6. Start the night when the list is sealed, before 02:00.** Mac plugged in, lid open, updates paused, `git status` clean.

```bash
ALIBI_MAX_USD=30 caffeinate -dimsu npm run night -- --target Sai03SkAr/corner-shop --hours 8.5 --crash-after 60 --canary-hash <from step 3>
```

Then nobody touches anything until it ends, 8.5 hours later: no pushes, merges or comments in either repo, and no use of the Claude account it runs on. If the whole program stops, `npm run night -- --run-id <id>` continues it, but the untouched hours start again.

**7. In the morning,** read the log before changing anything.

- `npm run verify-log -- runs/<id>`, and check that the report shows 6 or more untouched hours.
- Publish the list of planted bugs (`~/.alibi-key/answer-key.json`, unchanged, so that its SHA-256 still matches), and build the report again with `npm run report -- runs/<id> --key ~/.alibi-key/answer-key.json`.
- Commit `runs/<id>/`, and replace the status note at the top of the README with the results.
- Bad run: fix it and start again by 10:00. A 6-hour run started after 17:59 cannot finish in time.
- Make the video (3 minutes or less), send the feedback form, and submit by 17:00. The deadline is 23:59.

## What must stay on Sai's Mac

- **The shop pull requests.** The sealed list of planted bugs and the progress file are only there. Don't run `scripts/day-shift/run.py` elsewhere: it would create every issue again.
- **The night run.** Only Sai has write access to `corner-shop`.

## Setting up another laptop

`npm install`, `npm test`, then sign Tirion in to your own Claude plan (details in the partner guide). Tirion uses it through Claude Code. Add this to `~/.tirion/config/user-settings.toml`:

```toml
[provider_profiles.claude-plan]
service = "claude_code"

[model_profiles.sonnet]
provider_profile = "claude-plan"
base_model = "claude-sonnet-5-5"

[roles]
build = "sonnet"
```

Works with Tirion 0.6.0.998 and Claude Code 2.1.352 (Mac) and 2.1.355 (Linux).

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
