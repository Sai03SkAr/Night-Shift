Read src/queue.ts, src/shift.ts (`stateOf`, `work`), test/queue.test.ts and "The queue" in docs/DESIGN.md. Make this change and nothing else.

A case takes about 80 seconds and $0.30, so after the first pass the cross-examinations would use up the whole budget in a few hours and the night would end early. Spread them over the night instead.

1. `QueueState` gets `startedAtMs` (from run.json's startedAt). In `nextWork`, before handing out a cross-examination: the share of the budget spent may not be ahead of the share of the night that has passed. If `costUsd > maxUsd * (nowMs - startedAtMs) / (endsAtMs - startedAtMs)`, return a wait of `IDLE_WAIT_MS`. First-pass cases, new pull requests and resumed cases are never held back. A wait keeps looking for new pull requests, as it does today. A night of zero length must not divide by zero.
2. While waiting, the shift must not start a case in the last 15 minutes: keep that rule and the end-of-night rule as they are.
3. The first time in a row that pacing causes a wait, log one `STEP` line, for example `pacing: $4.10 of $30.00 spent, 8% of the night passed; next cross-examination later`. Do not log it again on every wait until a case has run in between.
4. Tests in test/queue.test.ts for: ahead of pace waits; on pace hands out the case; the first pass is not held back; a new pull request is not held back; a resumed case is not held back. One test for the log line in the shift tests.
5. docs/DESIGN.md, "The queue": one or two plain sentences.

Run only the changed test files with `gtimeout 80`, then `npm run typecheck`. Report the real results.
