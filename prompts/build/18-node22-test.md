In test/fixer.test.ts, "opens one draft with the check output after a second conflict, and never marks it ready" fails on GitHub (Node 22) and passes on Node 26. The pull request body holds the last 30 lines of `node --test` output, and on Node 22 the failing test's title ("ignores coupons") is above those lines. The product is right; the test expects too much.

Change only that test: check that the code block holds text that both versions print near the end, for example the assertion's `expected: 100`. Keep every other check of the test. Do not touch src/.

Run it with this Node, and with Node 22 through `gtimeout 80 npx --yes node@22 node_modules/vitest/vitest.mjs run test/fixer.test.ts -t "opens one draft" --coverage.enabled=false`. If npx has no network, say so. Report the real results.
