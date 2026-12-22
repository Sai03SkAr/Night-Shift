One small change in src/lib/paths.ts and its test in test/lib.test.ts, nothing else. Read only those two files.

SonarQube still reports tssecurity:S8707 (path traversal from command-line arguments): `--run-id` -> `buildPaths(runId)` -> `run` -> `logJsonl` -> readFileSync in src/ledger.ts. The pattern check in `checkRunId` works, but the analyser does not see it as a guard on the path. Add the standard second guard in `buildPaths`, for both folders named after the run id (`run` and `home`): resolve the full path from its base folder, and throw a clear error unless the resolved path starts with the resolved base folder plus the path separator. Every other path must be built from the checked, resolved value. Use one small helper for both. Keep `checkRunId`. No NOSONAR comment.

Test the helper directly: a name that leaves the base folder, a sibling folder that shares the base's name as a prefix, and an ordinary name.

Then run, alone and in the foreground: `timeout 80 npx vitest run test/lib.test.ts test/ledger.test.ts test/night.test.ts` and `timeout 80 npm run typecheck`. Do not run anything else. Report the real results.
