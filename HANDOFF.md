# Handoff: 23 December, morning

**The night run is done and the code is finished.** What is left is the video, the feedback form and the submission. If you use Claude Code, tell it: **"Read HANDOFF.md and README.md, and continue."**

- [README.md](README.md): what Alibi is, the night's results, and what it missed
- [docs/DESIGN.md](docs/DESIGN.md): how it works
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): the full plan. Section 14 is the video, section 17 the checklist

## Where it stands

| Part | State |
|---|---|
| Night run | Done: `runs/2026-12-22-1827-night`, 7.23 untouched hours, log chain intact |
| First run | Stopped on purpose, kept in `runs/2026-12-22-1646-night`. The README says why |
| Planted bugs | Revealed. 6 of 6 pull requests flagged, 5 of 6 bugs pinned down by a test |
| Fixes on corner-shop | [Pull request 55](https://github.com/Sai03SkAr/corner-shop/pull/55) passed SonarQube. 11 drafts wait for a decision. **Leave them open:** they are evidence |
| Tests | 505 of 505 pass on the Mac |

## What is left

The deadline is 23 December, 23:59 IST. We aim for 17:00.

1. **Video**, 3 minutes or less. It must show Tirion building the project, the agents at work, and the pull-the-plug test. Raw clips are in [demo/](demo/README.md).
2. **Feedback form** on Tirion and Omega. Notes for it are below.
3. **Submit** on the [WeMakeDevs project page](https://www.wemakedevs.org/hackathons/nightshift): the repo, the [SonarQube project](https://sonarcloud.io/project/overview?id=Sai03SkAr_Night-Shift), the video, the form, and the post links if we make posts.
4. Optional, before the deadline: posts on X and LinkedIn, and a star for [Omega](https://github.com/future-agi/omega).

## Notes for the feedback form

**Tirion, good:** headless runs with a result file and an output schema made it easy to use as a worker. It refused to edit tests it was told not to touch, and said plainly when a job could not be done.

**Tirion, trouble:** a shell command that takes over about 2 minutes, or touches a `.env*` file, becomes a background task, and the headless session ends with "Claude Code stopped before it answered". The messages for a used-up plan are worded in several ways, so a script has to match text. The sandbox cannot run `npm install`.

**Omega, good:** checkpoints after each step made it simple to resume a killed case at the right step.

**Omega, trouble:** a worker started before a `kill -9` keeps running, so we had to find and kill it on restart. `sandbox.dispose()` has to be awaited, or detached children live on for about 10 ms.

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
