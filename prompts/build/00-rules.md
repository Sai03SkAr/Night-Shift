House rules for every build prompt:
- Node 22.18+, ESM, TypeScript run directly by Node (type stripping): only erasable syntax (no enums, no parameter properties, no namespaces), relative imports end in `.ts`, `import type` for types.
- Strict TypeScript with `noUncheckedIndexedAccess`. No `any`. `npm run typecheck` runs `tsc --noEmit`.
- Vitest with v8 coverage writing lcov. Aim for 90% line coverage. Tests must check behaviour, not implementation.
- The code must pass SonarQube's default gate: no cognitive complexity over 15, no nested ternaries, no unused code, no empty catch, `node:` import prefixes, `replaceAll` over global-regex replace, no commented-out code, no slow regexes, no shell strings (use execFile/spawn with argument arrays).
- Small modules, few abstractions, comments only for a "why" the code cannot show.
- Never install anything from the `@omega` npm scope. Omega is `@future-agi/omega-core`. Its cookbook sometimes imports `@omega/core`; rewrite those imports.
- Do not commit, push or change git settings. Finish by running typecheck and tests, and report the real results.
- Never read, list or grep `.env*` files, by name or through a wildcard: Tirion turns that command into a background task and the session dies. For settings, read the design. Never let a command run longer than 90 seconds (use `gtimeout 80` on macOS, `timeout 80` on Linux), and never start a background task, for the same reason.
