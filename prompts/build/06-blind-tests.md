Read docs/DESIGN.md. An earlier session wrote src/lib/target.ts, src/lib/github.ts, src/lib/blindroom.ts, src/roles/docket.ts, src/roles/blind-writer.ts, src/roles/witness.ts, src/roles/meaning.ts and tests for target and github, following prompts/build/02-blind.md (read it), and then lost its connection. Finish that work. Follow the house rules attached.

1. test/github.test.ts has two type errors (lines 83 and 84), and test/target.test.ts or test/github.test.ts seems to hang or take over 90 seconds: find out why and fix the cause, whether it is in the test or in the code. No single test file may take over 15 seconds.
2. Read each source file critically against the design and the prompt. Fix what is wrong or missing.
3. Write test/blindroom.test.ts, test/docket.test.ts, test/blind-writer.test.ts, test/witness.test.ts and test/meaning.test.ts with the cases 02-blind.md lists.

Edit only the files named here. Another session is writing the engine (src/case.ts, src/night.ts and others) and a third the report. Use no network. Always run tests with a time limit, for example `gtimeout 60 npx vitest run test/witness.test.ts`, and never leave anything running in the background.
