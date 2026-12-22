Read docs/DESIGN.md first. The engine is finished and works; a review found three things. Fix exactly these, with tests, and nothing else.

1. src/ledger.ts, `untouchedHours`: it measures from one RUN_START to the next, so time when the program was dead counts as untouched running. Proven: a night that ran 5 minutes, was dead for 5 h 55 min and ran 5 minutes more reports 6 hours. This number is our evidence for a hackathon rule, so it must never be too high.
   - A stretch starts at a RUN_START and ends at the last log line before the next RUN_START, or at the last log line of the log.
   - A stretch is also cut wherever two neighbouring log lines are more than 15 minutes apart (the heartbeat is every 5 minutes, so a longer silence means the program or the computer was not running). The part before and the part after the silence count separately.
   - A shift that died and was restarted by the parent does not end a stretch: nobody touched it.
   - Round down, not to nearest. Correct the existing test that expects the old rule, and add tests for the dead time, the silence and the restart.

2. The night never writes its Morning Report, and the Clerk agent in src/roles/clerk.ts is never called. The design makes the Clerk an Omega agent step plus code. When the night ends for any reason except a stop signal, write the ledger, run the Clerk as an Omega agent on the same TirionModel (role `clerk`) used by the other agents, and write report/index.html and report/discord.txt through the code src/report.ts already has (export what you need, do not copy it).
   - If the Clerk's answer fails or cannot be used, the report is still written with the fallback words the code already has, and the log says so.
   - The night must end within 5 minutes even if the Clerk hangs or the provider's quota is used up. A report that fails must never change the night's exit code or lose the ledger.
   - After a stop signal, write the report with the fallback words and do not call the Clerk.
   - The Clerk's work must come before RUN_END in the log. Its cost counts in the ledger's costUsd.
   - The stand-in Tirion must answer the Clerk too. Add two checks to the plug-test: the report page exists and carries the STAND-IN MODE banner, and the Clerk ran exactly once.

3. src/night.ts: the give-up message says the shift died "without a break", but the count covers the whole night. Make the message true. Keep the limit.

Finish with `npm run typecheck`, the full `npm test` and `npm run plug-test`, each under a time limit, and report their real results. Keep the plug-test under 60 seconds.
