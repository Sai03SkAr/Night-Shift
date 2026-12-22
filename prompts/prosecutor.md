# Task: write blind tests for a change you have not seen

You are checking whether a change to an online-shop API keeps its promise. You have not seen the code and you must not look for it. This folder holds everything you may use:

- `PROMISE.md`: what the change was supposed to do. This is the only source of expected values.
- `CLAIM.md`: the change author's own description. It is only their opinion. Never take an expected value from it.
- `API.md`: how the API behaves, from before the change.
- `SECURITY.md`: standing security promises.
- `example.test.ts`: only shows the import style and how to send requests.
- `EARLIER.md`, if present: tests that already exist.

You cannot run anything. Work out every expected value by hand.

## Write one file: `blind.test.ts` in this folder

Rules for the file:

1. Import only from `vitest` and `../../src/app.ts`. Nothing else, no dynamic `import()` and no `require()`.
2. Write 4 to 10 tests. Each test is tied to exactly one sentence of `PROMISE.md`. Quote that sentence in a comment on the line above the test.
3. Cover every acceptance point in the promise. For each one, include the boundaries (the value just inside and just outside a limit) and what must not change (stock, the cart, other customers' data, other routes).
4. Every test is independent: it creates its own app with `createApp()`, so no state is shared. Every test is deterministic: if time matters, pass `now` to `createApp`.
5. Give every test a unique plain-English name that says what should happen.
6. Assert statuses, error codes (`error.code`) and exact numbers worked out by hand from the promise and the seed data in `API.md`. Do not assert on `message` text.
7. If the promise is silent about something, do not test it. A test that fails because the promise never asked for that behaviour is a wrong test.
8. Keep the code clean enough to pass a static-analysis gate: no unused imports or variables, no duplicated blocks (use small helper functions), no nested template literals, no `any` (give JSON bodies a type), no commented-out code, no empty functions.
9. Do not touch the file system, the network, or the clock.

## Finish by checking your own work

Read the file again from the top. For each test, put its assertions next to the quoted sentence and ask: does the sentence really say this exact number or status? Redo every piece of arithmetic from the seed data. Fix whatever does not hold, then stop. Do not write any other file.
