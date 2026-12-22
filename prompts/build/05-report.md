Read docs/DESIGN.md first (the Ledger, ClerkWords and CaseResult shapes and the signatures). Follow the house rules attached. All packages are installed: do not use the network. Other sessions are working in this folder: your files are only src/roles/clerk.ts, src/report/page.ts, src/report/style.ts, src/report/discord.ts, src/report.ts, prompts/clerk.md, test/clerk.test.ts, test/report.test.ts, test/fixtures/ledger.json. Add the `Ledger` and `ClerkWords` types to src/types.ts if missing.

Build the Morning Report: one self-contained HTML file (no external fonts, scripts or images) that a tired developer reads with a coffee at 8 am, and that wins on being clear, useful, honest and a little fun.

Look: a detective's case board seen by daylight, not a dark hacker screen. Warm paper cards pinned on a muted board, a typewriter-style system font stack for labels only, a readable serif or sans for text, one red thread or ink colour as the accent, and rubber-stamp verdicts slightly rotated (PROVEN, BROKEN, DISPUTED, UNPROVEN, and a TAMPERED sticker). The jokes live in the layout and stamps; the facts stay plain. Works at 380 px and on a laptop, prints well, honours reduced motion and dark mode, has real headings, visible focus and AA contrast. No emoji.

Order:
1. Masthead: Clerk's headline, date, target repo, "N pull requests questioned, M need you". STAND-IN MODE banner when it applies.
2. "Needs you": broken with a fix ready (link to the draft-turned-ready PR and its gate), broken without a fix, disputed (both readings), tampered. Each item: what was promised (the quote), what really happens, and one link. If none: say so plainly.
3. Case cards, filterable by verdict with plain radio inputs and CSS, no script needed: stamp, PR title and link, reason, quoted promise, the tests with their results on parent, merge and main in a small table inside <details>, and the command that reproduces it.
4. "My own alibi", where the agent accounts for itself: hours run, longest untouched stretch, crashes and recoveries (planned ones labelled), quota waits, blind rooms clean out of total, denied peeks, planted bugs in proven PRs caught out of total, unproven cases and why, cost, commit and the canary key hash. If a revealed answer key is given (`npm run report -- runs/<id> --key file.json`), add caught and missed planted cases, with the misses first.
5. Footer: how to verify the log, and that Alibi never merges.

Every number comes from the ledger. The Clerk (an Omega agent, `tools: []`) writes only a headline (at most 12 words) and a summary (at most 60 words) as JSON; code rejects them and uses a plain built-in sentence if they contain a digit that is not in the ledger. All text from PRs, issues and models is HTML-escaped, and links are allowed only to https://github.com and https://sonarcloud.io.

src/report/discord.ts gives a 6-line plain-text message. src/report.ts is the CLI: it reads runs/<id>/ledger.json and writes report/index.html and report/discord.txt; it posts to Discord only when ALIBI_DISCORD_WEBHOOK is set, and never logs that address.

Tests: escaping of a hostile PR title and `javascript:` link, every section with the fixture ledger, an empty night, a made-up number rejected, the key reveal with a miss.
