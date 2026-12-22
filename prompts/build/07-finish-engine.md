Read docs/DESIGN.md first, all of it, then prompts/build/04-engine.md. An earlier session did part of 04-engine.md and was stopped. Finish it.

Already there: src/case.ts, src/case/steps.ts and src/case/board.ts (item 1, not tested yet), test/case-world.ts (a test helper, just started), and items 7, 8, 9, 11 and 12. Read them critically first; keep what is good.

Still missing: src/queue.ts, src/shift.ts, src/night.ts, src/ledger.ts, src/plug-test.ts, scripts/standin/ (items 2 to 6), and every test listed at the end of 04-engine.md, including the tests for src/case.ts. The other sessions 04 mentions are finished, so any file may be edited if it needs to be.

Also fix one failing test: test/leftovers.test.ts, "kills a detached child that outlived its worker". What is known: the sweep itself works on a real detached process. In the test, the detached child is alive just after runTirion returns and its folder is right, but it is gone a moment later, before the sweep lists processes. Find out what ends it (the fake worker, the wrapper or the test setup) and fix the cause. Do not weaken or skip the test.

Finish with `npm run typecheck`, the full `npm test` and `npm run plug-test`, each under a time limit, and report their real results.
