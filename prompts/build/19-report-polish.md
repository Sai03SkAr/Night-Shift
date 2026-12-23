Read src/report/figures.ts, src/report/page.ts, src/types.ts and test/report.test.ts. Two small repairs in the Morning Report, found on the first full night. Change nothing else.

1. Tamper flags of the same pull request are repeated once per pass, so one skipped test is listed four times. List each distinct flag (kind, file, quote) once per pull request, in the "Needs you" section and on the case card. Reuse `mergeFlags` from src/case/board.ts if the import is clean. Counts must stay right.
2. "What really happens" and "Reading two: the code" show the failure message with its stack trace. Show only the message: cut at the first stack line (`at ` followed by a function, a path or `async`, at the start of a line or after a space in text that was already put on one line). An ordinary sentence with the word "at" must stay whole. Keep the full message in the expandable test list.

A test for each. Run only test/report.test.ts with `gtimeout 80`, then `npm run typecheck`. Report the real results.
