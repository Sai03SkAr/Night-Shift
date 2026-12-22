The night was run for the first time with the real Tirion, on the plug-test shop with stand-in GitHub and SonarQube. The engine worked. These things need fixing. Do only them.

1. scripts/standin/shop: the issues do not name the routes and fields they mean (`/shipping`, `/coupon`), so real blind writers guessed `POST /orders` and the Judge rightly dropped those tests. Both cases ended `unproven`. Write the three issue.md files the way the real shop's issues are written: the method and route, the exact request and response fields with their units, the boundary, and which requests need a token. Make base/API.md give the exact shape of a cart line and what the current code does. Do not reveal that pull request 2 is broken, and keep that bug: its code must clearly break a sentence of its issue. The stand-in Tirion must still work with the new texts.
2. src/plug-test.ts, `--real`: it stops the night after 85 seconds, but real Tirion needs about 90 seconds for one case and more for a fix. With `--real`:
   - allow 25 minutes and print one progress line per finished step, so a person can see that it moves
   - kill the shift about 10 seconds after the fixer's job starts, not at once, so the worker is really working
   - keep every check about the crash: resumed at fixer-1, earlier steps once, leftovers killed, exactly one pull request, log chain, report, exit code
   - verdicts come from a real model, so require only that #2 is `broken` and that its fix is `ready`; print the other two without judging them
   - the exact stand-in checks and the 85 seconds stay as they are without `--real`
   - test the difference between the two modes in-process without starting the real Tirion
3. src/lib/tirion.ts, `workerEnv`: also pass CLAUDE_CONFIG_DIR. It is a folder path, not a token, and without it a person whose Claude login is not in the default folder cannot run the engine at all. Test it, and add it to the allowlist sentence in docs/DESIGN.md.
4. src/night.ts, `isStandIn`: a variable set to its real default (`tirion`, `gh`, `https://sonarcloud.io`) is not a stand-in. Today copying .env.example into the environment would label a real night STAND-IN MODE. Test it. The default values must exist in one place only.

Run each check alone, in the foreground, output to a file, printing only the last lines: `timeout 80 npx vitest run <the files you changed>`, `timeout 80 npm run typecheck`, `timeout 80 npm run plug-test`. Do not run the full suite, coverage or `--real`: the reviewer does. Report the real results.
