// A case board by daylight: warm paper cards pinned to a muted board, one red thread, rubber-stamp verdicts.
// Colour pairs were checked for WCAG AA (4.5:1 for text) against the card or board they sit on.
export const STYLE = `
:root {
  color-scheme: light dark;
  --board: #d6cfc0;
  --board-edge: #b9b09d;
  --paper: #fffaf0;
  --paper-edge: #d8ccb2;
  --ink: #231f1a;
  --muted: #5a5246;
  --thread: #a31621;
  --proven: #1c6a38;
  --broken: #a31621;
  --disputed: #8a4a00;
  --unproven: #4f4a42;
  --tag-bg: #ffe27a;
  --tag-ink: #231f1a;
  --link: #0b4f8a;
  --code-bg: #efe6d0;
  --serif: Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif;
  --type: ui-monospace, "SF Mono", "Courier New", Courier, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --board: #25221e;
    --board-edge: #3a352d;
    --paper: #35302a;
    --paper-edge: #4b443a;
    --ink: #f3ead8;
    --muted: #cfc5b2;
    --thread: #ff8f86;
    --proven: #86d6a0;
    --broken: #ff8f86;
    --disputed: #f2b863;
    --unproven: #cfc5b2;
    --tag-bg: #ffe27a;
    --tag-ink: #231f1a;
    --link: #8fc7ff;
    --code-bg: #28241f;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  padding: 1rem;
  background: var(--board);
  color: var(--ink);
  font-family: var(--serif);
  font-size: 1.0625rem;
  line-height: 1.55;
}
main { max-width: 62rem; margin: 0 auto; }
h1, h2, h3 { line-height: 1.2; margin: 0 0 .5rem; }
h1 { font-size: clamp(1.6rem, 5vw, 2.4rem); }
h2 {
  font-family: var(--type);
  font-size: 1.05rem;
  letter-spacing: .12em;
  text-transform: uppercase;
  margin: 2.2rem 0 .8rem;
  padding-bottom: .3rem;
  border-bottom: 3px solid var(--thread);
}
h3 { font-size: 1.1rem; }
a { color: var(--link); text-underline-offset: .15em; }
a:focus-visible, summary:focus-visible, input:focus-visible + label {
  outline: 3px solid var(--thread);
  outline-offset: 3px;
}
code, pre, .label, th { font-family: var(--type); }
pre {
  margin: .4rem 0;
  padding: .6rem .75rem;
  background: var(--code-bg);
  border: 1px solid var(--paper-edge);
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: .85rem;
}
.label { font-size: .78rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.card {
  position: relative;
  background: var(--paper);
  border: 1px solid var(--paper-edge);
  box-shadow: 0 2px 0 var(--paper-edge), 0 6px 14px rgba(0, 0, 0, .18);
  padding: 1rem 1rem 1rem 1.1rem;
  margin: 0 0 1.1rem;
  overflow-wrap: anywhere;
}
.card::before {
  content: "";
  position: absolute;
  top: -.4rem;
  left: 1rem;
  width: .8rem;
  height: .8rem;
  border-radius: 50%;
  background: var(--thread);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .4);
}
.masthead { border-top: 6px double var(--ink); padding-top: .8rem; }
.masthead .count { font-family: var(--type); font-size: 1.05rem; margin: .4rem 0; }
.banner {
  margin: 0 0 1rem;
  padding: .6rem .9rem;
  background: var(--tag-bg);
  color: var(--tag-ink);
  border: 3px dashed var(--tag-ink);
  font-family: var(--type);
  font-weight: 700;
  letter-spacing: .1em;
}
.stamp, .sticker {
  display: inline-block;
  font-family: var(--type);
  font-weight: 700;
  letter-spacing: .14em;
  text-transform: uppercase;
  padding: .1rem .55rem;
  border: 3px solid currentColor;
  border-radius: .25rem;
  transform: rotate(-3deg);
  background: var(--paper);
}
.stamp.proven { color: var(--proven); }
.stamp.broken { color: var(--broken); transform: rotate(2.5deg); }
.stamp.disputed { color: var(--disputed); transform: rotate(-1.5deg); }
.stamp.unproven { color: var(--unproven); border-style: dashed; transform: rotate(1.5deg); }
.sticker {
  background: var(--tag-bg);
  color: var(--tag-ink);
  border-color: var(--tag-ink);
  border-style: dotted;
  transform: rotate(4deg);
  margin-left: .4rem;
}
@media (prefers-reduced-motion: no-preference) {
  .stamp { animation: thud .35s ease-out both; }
  @keyframes thud { from { transform: scale(1.5) rotate(-12deg); opacity: 0; } }
}
.needs { list-style: none; margin: 0; padding: 0; }
.needs .card { border-left: 6px solid var(--thread); }
.quote {
  margin: .5rem 0;
  padding: .3rem .8rem;
  border-left: 4px solid var(--paper-edge);
  font-style: italic;
}
dl.facts { display: grid; grid-template-columns: 1fr; gap: .1rem 1rem; margin: .5rem 0; }
dl.facts dt { font-family: var(--type); font-size: .8rem; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin-top: .5rem; }
dl.facts dd { margin: 0; }
.board { display: flex; flex-wrap: wrap; gap: .5rem; }
.board > .label, .board > .cases { flex: 1 0 100%; margin: 0; }
.board > .cases { margin-top: .8rem; }
.board > input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.board > label {
  font-family: var(--type);
  font-size: .85rem;
  padding: .35rem .8rem;
  background: var(--paper);
  border: 2px solid var(--paper-edge);
  cursor: pointer;
}
.board > input:checked + label { border-color: var(--thread); font-weight: 700; box-shadow: inset 0 -4px 0 var(--thread); }
.case-head { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem .8rem; }
.case-head h3 { margin: 0; flex: 1 1 14rem; }
.tablewrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: .9rem; margin: .5rem 0; }
th, td { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid var(--paper-edge); vertical-align: top; }
th { font-size: .75rem; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
td.pass { color: var(--proven); font-weight: 700; }
td.fail { color: var(--broken); font-weight: 700; }
td.flaky { color: var(--disputed); font-weight: 700; }
details { margin: .6rem 0; }
summary { cursor: pointer; font-family: var(--type); font-size: .9rem; padding: .2rem 0; }
.alibi-grid { display: grid; grid-template-columns: 1fr; gap: .2rem 1.5rem; margin: 0; }
.alibi-grid div { padding: .45rem 0; border-bottom: 1px dotted var(--paper-edge); }
.alibi-grid dt { font-family: var(--type); font-size: .8rem; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.alibi-grid dd { margin: 0; font-size: 1.1rem; }
.wide { grid-column: 1 / -1; }
.empty { font-style: italic; }
footer { margin-top: 2.5rem; padding-top: .8rem; border-top: 3px double var(--ink); font-size: .95rem; }
@media (min-width: 40rem) {
  body { padding: 2rem; }
  dl.facts { grid-template-columns: 11rem 1fr; }
  dl.facts dt { margin-top: 0; padding-top: .15rem; }
  .alibi-grid { grid-template-columns: 1fr 1fr; }
}
@media print {
  body { background: #fff; color: #000; padding: 0; font-size: 11pt; }
  .card { box-shadow: none; break-inside: avoid; border-color: #888; }
  .board > input, .board > label, .board > .label { display: none; }
  .cases .case { display: block !important; }
  a { color: #000; }
  a[href^="https"]::after { content: " (" attr(href) ")"; font-size: .8em; overflow-wrap: anywhere; }
}
`;

// One rule per filter: with radio N checked, every case card without that tag is hidden. No script runs.
export function filterRules(tags: string[]): string {
  return tags
    .map((tag) => `#f-${tag}:checked ~ .cases .case:not([data-tags~="${tag}"]) { display: none; }`)
    .join("\n");
}
