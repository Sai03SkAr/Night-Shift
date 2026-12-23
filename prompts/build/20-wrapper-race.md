Read src/lib/tirion-wrapper.ts, src/lib/leftovers.ts (`processStart`) and the wrapper's tests.

A race: `runWrapper` awaits `processStart(pid)` before it pipes the worker's output and before it listens for "close". When the worker ends within that gap, Node discards the unread output and emits "close" with nobody listening. The wrapper then never settles and Node exits with 13, so the worker's exit code and transcript are lost. Under load this made "waits after the last resume of a silent lost connection" in test/tirion.test.ts fail once.

1. First write a test that fails every time on the current code: a worker that prints a line and exits with 75 at once, while the start-time lookup is slow. Make the lookup slow without changing the production interface more than needed, for example a `ps` script first in PATH that sleeps 300 ms. The test expects exit code 75 and the line in the transcript. Run it and see it fail.
2. Then fix it: pipe the output and start waiting for "close" right after the spawn, before anything is awaited. The worker file must still be written, with the same content. A worker that cannot be started must still give 127, without an unhandled rejection.

Change nothing else. Run only the wrapper's test file and test/tirion.test.ts with `gtimeout 80`, then `npm run typecheck`. Report the real results, including the failing run.
