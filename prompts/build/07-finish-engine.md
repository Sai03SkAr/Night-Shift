Read docs/DESIGN.md first, all of it, then prompts/build/04-engine.md. An earlier session did part of 04-engine.md and was stopped. Finish it.

Already there: src/case.ts, src/case/steps.ts and src/case/board.ts (item 1, not tested yet), test/case-world.ts (a test helper, just started), and items 7, 8, 9, 11 and 12. Read them critically first; keep what is good.

Still missing: src/queue.ts, src/shift.ts, src/night.ts, src/ledger.ts, src/plug-test.ts, scripts/standin/ (items 2 to 6), and every test listed at the end of 04-engine.md, including the tests for src/case.ts. The other sessions 04 mentions are finished, so any file may be edited if it needs to be.

Also fix one failing test: test/leftovers.test.ts, "kills a detached child that outlived its worker". The cause is known and proven, so do not investigate it again:
- `launch()` in src/lib/tirion.ts calls Omega's `sandbox.dispose()` in its `finally` without awaiting it. `LocalSandbox.dispose()` is async and kills every detached descendant of the sandbox's commands (node_modules/@future-agi/omega-core/dist/sandbox-orphan-reap.js).
- So the child is still alive when `runTirion` returns and Omega kills it about 10 ms later. The sweep races with that. On an idle Linux machine the test passes, and in the full suite it fails.

The fix has two parts:
1. src/lib/tirion.ts: await `sandbox.dispose()`, so nothing of a finished worker is still being killed after `runTirion` returns. Add a test: after `runTirion` returns, the detached child of a finished worker is gone.
2. The sweep exists for a shift that was SIGKILLed, where Omega never gets to clean up. Make the test set up that real case: start the worker through src/lib/tirion-wrapper.ts directly, without Omega, so that the child really outlives it. Keep every existing assertion. Do not weaken, skip or retry the test, and do not add sleeps.

The plug-test's leftover must come from the same real case: SIGKILL the shift while the Fixer's worker is running.

Finish with `npm run typecheck`, the full `npm test` and `npm run plug-test`, each under a time limit, and report their real results.
