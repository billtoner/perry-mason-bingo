#!/usr/bin/env node
"use strict";
// Fail the build if squares.txt can't make a 5x5 card, has malformed lines, a one-member group,
// or a square (or single word) over the length limits that keep cells tidy on a phone.
const fs = require("fs");
const path = require("path");
const { parseSquares, capacity, looksLikeSquares } = require("../bingo.js");

// Usage: lint-squares.js [file]   (defaults to the repo's squares.txt; the tests pass temp files)
const file = process.argv[2] || path.join(__dirname, "..", "squares.txt");
const text = fs.readFileSync(file, "utf8");
const warnings = [];
const squares = parseSquares(text, (m) => warnings.push(m));

// A square longer than this needs more lines than a square 5x5 cell holds at phone widths. The
// page never cuts text off — the cell's row grows instead — so this limit keeps the grid tidy.
const MAX_LEN = 42;
// Caps how badly a single word can break; it does not guarantee a word stays whole. Measured in
// headless Chrome on 2026-11-27: words of 11-13 characters still split mid-word on phones (a 5x5
// cell at 320px has room for about 9), usually at a hyphen and with nothing cut off. 13 is the
// longest word in the list today ("strangulation"); hyphens are break points.
const MAX_WORD = 13;

let ok = true;
// The page runs looksLikeSquares() on the fetched body first and refuses the WHOLE list if it
// fails — a guard against a captive portal / host error page served with a 200. A real squares
// file whose first line starts with "<" trips it too: it parses and lints fine but every visitor
// gets an error. Mirror the guard here so such a body can't pass the gate and deploy.
if (!looksLikeSquares(text)) {
  console.error('FAIL: squares.txt starts with "<" or has no content, so the page would refuse the whole list as markup. Reword or remove the first line.');
  ok = false;
}
// Capacity, not raw count: a group contributes at most one square per card.
const cap = capacity(squares);
if (cap < 25) {
  console.error(`FAIL: squares.txt yields capacity ${cap} (ungrouped + distinct groups) from ${squares.length} squares; need at least 25 for a 5x5 card.`);
  ok = false;
}
// A group with a single member is almost certainly a typo (acts like a plain square).
const groupCounts = Object.create(null);
squares.forEach((s) => { if (s.group) groupCounts[s.group] = (groupCounts[s.group] || 0) + 1; });
Object.keys(groupCounts).forEach((g) => {
  if (groupCounts[g] < 2) {
    console.error(`FAIL: group "${g}" has only ${groupCounts[g]} member; a group needs 2+ (likely a typo).`);
    ok = false;
  }
});
squares.forEach((s) => {
  if (s.text.length > MAX_LEN) {
    console.error(`FAIL: square "${s.text}" is ${s.text.length} chars; keep squares to ${MAX_LEN} or fewer so they fit a 5x5 cell.`);
    ok = false;
  }
  s.text.split(/[\s-]+/).forEach((w) => {
    if (w.length > MAX_WORD) {
      console.error(`FAIL: in square "${s.text}", the word "${w}" is ${w.length} chars; keep single words to ${MAX_WORD} or fewer (or hyphenate) so they fit across a cell on a phone.`);
      ok = false;
    }
  });
});
// A square whose text starts with "#" is read as a comment and silently never appears. Past the
// header block, a "#" line with a "|" in it looks like a square, not a comment.
let pastHeader = false;
text.split(/\r?\n/).forEach((line, idx) => {
  const t = line.trim();
  if (!t) return;
  if (t.charAt(0) !== "#") { pastHeader = true; return; }
  if (pastHeader && t.includes("|")) {
    console.error(`FAIL: squares.txt line ${idx + 1}: "${t}" starts with "#", so it is a comment and will never be dealt. Reword the square, or drop the "|" if it really is a comment.`);
    ok = false;
  }
});
warnings.forEach((w) => { console.error("FAIL: " + w); ok = false; });

if (ok) {
  console.log(`squares.txt OK: ${squares.length} squares, no warnings.`);
  process.exit(0);
}
process.exit(1);
