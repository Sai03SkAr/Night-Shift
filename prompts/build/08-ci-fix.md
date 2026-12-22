Make exactly these three small edits and nothing else. Do not read other files. Do not run the full test suite, start background tasks or touch .env files.

1. src/lib/exec.ts, in `run()`: before `child.stdin?.end(options.input)`, add an `error` listener on `child.stdin` that ignores the error, with a one-line comment: a child that exits before reading its input raises EPIPE, and its exit code already tells the caller. Without it the whole process crashes.
2. test/lib.test.ts: add one test next to the existing `run` tests: `run("true", [], { input: "x".repeat(5_000_000) })` resolves with code 0.
3. test/fixer.test.ts line 35: change the sample project's test script from `node --test tests/` to `node --test`, because Node 22 treats a folder argument as a module.

Then run only: `gtimeout 80 npx vitest run test/lib.test.ts test/fixer.test.ts` and report the result.
