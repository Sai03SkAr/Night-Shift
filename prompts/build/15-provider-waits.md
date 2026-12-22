Read src/lib/tirion.ts, test/tirion.test.ts, test/fixtures/fake-tirion.ts, and `Supervisor.run` in src/night.ts. Make these changes and nothing else.

The night must wait out a used-up plan or an outage. Today it would mark case after case `unproven`, because the real messages are not recognised.

1. `isQuota` in src/lib/tirion.ts: recognise these real messages (taken from Tirion's own documentation and from Claude Code) in the result's `error`:
   - `Your Claude plan's limit is reached · resets in 2h` and `Your Claude plan's extra usage limit is reached · try again once it resets`
   - `claude-plan is out of quota`
   - `Sonnet's weekly limit reached`
   - `You've hit your session limit · resets 11:20pm`
   - `reached your 5-hour usage limit`
   - `Claude's service didn't take the request · try again in a moment` (a full or failing service: waiting is the right answer too)
   They may stand behind a prefix such as `provider stream failed: `, and the apostrophe may be ' or ’. Quota is checked before connection, so keep that order. Only the existing patterns may look at `final_text`; the new ones look at `error` only. Test every message above through `classify(1, ...)`.
2. An outage without a known message: when an attempt ends `failed`, or `connection` with no resumes left, and it produced 0 output tokens, the worker never got an answer. Treat it like a quota wait: same waits, `onQuotaWait`, stops when the night is over. Log it as `QUOTA_WAIT` with the message `no answer from the provider; waiting N minutes`. After 12 such waits in one job, return the failure. When `nightOver` is not given, or the result file has no `usage` at all, behave as today, so a broken command line still fails at once. Give the fake Tirion a step for it and test: it waits, retries and succeeds; it stops at the end of the night; a failure with output tokens still returns `failed` at once.
   Check that the resume counter starts again after a wait.
3. `Supervisor.run` in src/night.ts: after an unexpected death the restart delay doubles with each unexpected death in a row (delay, 2x, 4x and so on, at most 64x), so an internet outage does not use up the 20 restarts in two minutes. A shift that lived at least 10 minutes starts the count of the delay again. The planned crash keeps the plain delay. The limit of 20 stays. Add a test with a fake sleep.
4. docs/DESIGN.md: update the sentences about `quota` and about restarting, in the same plain style.

Run only the changed test files, with `gtimeout 80`, then `npm run typecheck`. Report the real results.
