The SonarQube gate is red on our pull request. Make it green by fixing the code and testing it, never by changing the gate, sonar-project.properties or the coverage settings, and never with NOSONAR, coverage-ignore comments or by moving files out of src/. Do only this.

1. Security, tssecurity:S8707, reported at src/ledger.ts line 66 (path built from command-line input): `--run-id` goes into file paths unchecked, so `--run-id ../../x` leaves the runs folder. Accept only letters, digits, dot, dash and underscore, starting with a letter or digit, at most 80 characters. Check it once, in the place every caller goes through (night, shift, and anything else that builds run paths from outside input), and throw a clear error. Case folder names read back from disk must also match the case-id shape before they are used in a path. Test the refusals.
2. Reliability, typescript:S2871, src/shift.ts line 49: give the sort an explicit, locale-independent order.
3. Coverage on new code is 66.4% and must be at least 80%; aim for 90%. Uncovered: src/shift.ts (128 lines), src/plug-test.ts (135), src/lib/log-channel.ts (21), src/night.ts (18). These run only as child processes in today's tests, which coverage does not see. Add in-process tests that check behaviour:
   - shift.ts: `runShift` from lock to clean finish with stand-in tools on a small throwaway repo; resuming an open case; skipping finished ones; pull requests merged after the docket froze; the budget and the limit; a stop. Inject what you need through small parameters rather than mocking modules.
   - plug-test.ts: call `main` in-process once and check the exit code and the printed table, and test that a failing check gives exit code 1 and prints what was expected.
   - log-channel.ts: the lock wait, the stale lock and the closed channel.
   Tests that only call code without checking its result do not count. Keep the full suite under 60 seconds, and leave no process or temp folder behind.

Finish with `npm run typecheck`, `npm run coverage` and `npm run plug-test`, each under a time limit, and report their real results with the coverage of the four files.
