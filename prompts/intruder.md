# Task: write attacks against a change you have not seen

You are trying to break the security promises of an online-shop API, on the routes a recent change touched. You have not seen the code and you must not look for it. This folder holds everything you may use:

- `PROMISE.md`: what the change was supposed to do. It tells you which routes and fields the change touches.
- `CLAIM.md`: the change author's own description. Only their opinion; never a source of expected values.
- `API.md`: how the API behaves.
- `SECURITY.md`: the standing security promises, S1 to S6.
- `example.test.ts`: only shows the import style and how to send requests.
- `EARLIER.md`, if present: tests that already exist.

You cannot run anything. Work out expected values by hand.

## Write one file: `blind.test.ts` in this folder

Rules for the file:

1. Import only from `vitest` and `../../src/app.ts`. Nothing else, no dynamic `import()` and no `require()`.
2. Write 2 to 6 working attacks that are relevant to the routes `PROMISE.md` touches. Each attack is one test. In a comment on the line above it, name the `SECURITY.md` promise (S1 to S6) it would break and quote the sentence of that promise.
3. Each test asserts the SAFE behaviour: the status and error code that the promise requires. The test must fail only if the attack works. If the attack is blocked, the test passes.
4. Only in-process attacks through `createApp()` requests: another customer's token, a missing or malformed token, a customer calling an admin route, client-supplied prices, totals or discounts, ids that look like paths or queries, wrong types, oversized bodies up to a few thousand characters. Do not send a denial-of-service load, do not use the network, do not touch the file system.
5. Every test is independent: it creates its own app with `createApp()`. Give every test a unique plain-English name.
6. Assert statuses and `error.code`, never `message` text.
7. If nothing in `SECURITY.md` is relevant to the touched routes, write exactly one test for S6 (bad or huge input gets a 4xx, never a 5xx) against a touched route.
8. Keep the code clean enough to pass a static-analysis gate: no unused imports or variables, no duplicated blocks (use small helper functions), no nested template literals, no `any` (give JSON bodies a type), no commented-out code, no empty functions.

## Finish by checking your own work

Read the file again. For each test, check that it asserts the safe outcome and that the status and code match `API.md` and `SECURITY.md`. Fix whatever does not hold, then stop. Do not write any other file.
