Your connection dropped. The work so far is reviewed and committed: typecheck, 437 tests and the plug-test pass. No background task is running. Finish these three small things and nothing else.

1. src/plug-test.ts is missing from the coverage report, so SonarQube counts it as 0%. Cause: Vitest's default coverage excludes match any file ending in `-test.ts`. In vitest.config.ts set `coverage.exclude` so that nothing under src/ is left out. This one change to the coverage settings is allowed because it adds a file. Confirm that src/plug-test.ts appears in coverage/lcov.info with real hits.
2. Add the tests that brief 10 item 1 asks for and that are still missing: refused run ids (`../../x`, `/etc/x`, `.hid`, empty, 81 characters) and accepted ones, through buildPaths; and a folder in cases/ whose name is not a case id is ignored by readResults and openCases.
3. Each full test run leaves about two `alibi-test-*` folders in the temp directory. Find the test that leaves them (something writes again after the clean-up) and fix the cause.

Finish with `npm run typecheck`, `npm run coverage` and `npm run plug-test`, one at a time, each under a time limit, and report their real results.
