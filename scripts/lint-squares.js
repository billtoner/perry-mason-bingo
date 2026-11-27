#!/usr/bin/env node
"use strict";
// Fail the build if squares.txt can't make a 5x5 card, has malformed lines, a one-member group,
// or a square (or single word) too long to fit a cell on a phone.
const fs = require("fs");
const path = require("path");
const { parseSquares, capacity } = require("../bingo.js");

// Usage: lint-squares.js [file]   (defaults to the repo's squares.txt; the tests pass temp files)
const file = process.argv[2] || path.join(__dirname, "..", "squares.txt");
const text = fs.readFileSync(file, "utf8");
const warnings = [];
const squares = parseSquares(text, (m) => warnings.push(m));

// A square longer than this runs out of lines inside a 5x5 cell at phone widths: cells are
// overflow:hidden, so the extra text is silently cut off.
const MAX_LEN = 42;
// A single word longer than this doesn't fit across a phone-width cell and has to be split
// mid-word. 13 is the longest in the list today ("strangulation"); hyphens are break points.
const MAX_WORD = 13;

let ok = true;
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
warnings.forEach((w) => { console.error("FAIL: " + w); ok = false; });

if (ok) {
  console.log(`squares.txt OK: ${squares.length} squares, no warnings.`);
  process.exit(0);
}
process.exit(1);
