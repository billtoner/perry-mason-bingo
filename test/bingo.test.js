"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const {
  mulberry32, weightedPick, parseSquares, capacity, cardFingerprint,
  readSeed, readSize, encodeMarks, decodeMarks, hasWin,
  resolveStart, touchIndex, adoptIndex, DEFAULT_SIZE, validSize, looksLikeSquares,
} = require("../bingo.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function synth(n) {
  const a = [];
  for (let i = 0; i < n; i++) a.push({ text: "S" + i, weight: (i % 5) + 1, group: "" });
  return a;
}
const texts = (card) => card.map((p) => p.text);

test("mulberry32 is deterministic and pinned to a known value", () => {
  const a = mulberry32(42), b = mulberry32(42);
  const seqA = [a(), a(), a()], seqB = [b(), b(), b()];
  assert.deepStrictEqual(seqA, seqB);
  assert.ok(seqA[0] >= 0 && seqA[0] < 1);
  // Known-answer: if this changes, every previously shared link produces a different card.
  assert.strictEqual(mulberry32(42)(), 0.6011037519201636);
});

test("golden card: a fixed synthetic list + seed + size yields a fixed board", () => {
  // Synthetic list (not squares.txt) so content edits never break this; pins the whole draw order.
  const items = synth(30);
  const card = texts(weightedPick(items, 16, mulberry32(7)));
  assert.deepStrictEqual(card, [
    "S1", "S3", "S29", "S19", "S14", "S12", "S13", "S8",
    "S18", "S24", "S6", "S4", "S25", "S17", "S9", "S21",
  ]);
});

test("golden card with a group: pins which squares follow a grouped pick", () => {
  // Same idea as above, but every sixth square shares group "g". Real cards almost always contain
  // a grouped square, so a change to the group branch would silently re-deal existing shared links.
  const items = synth(30).map((s, i) => (i % 6 === 0 ? { ...s, group: "g" } : s));
  const card = weightedPick(items, 16, mulberry32(7));
  assert.deepStrictEqual(texts(card), [
    "S1", "S3", "S29", "S19", "S14", "S12", "S9", "S7",
    "S17", "S23", "S4", "S8", "S27", "S20", "S11", "S13",
  ]);
  assert.strictEqual(card.filter((p) => p.group === "g").length, 1);   // S12, and only S12
});

test("weightedPick biases toward heavier squares (fails if weights are ignored)", () => {
  const items = [
    { text: "H1", weight: 5, group: "" }, { text: "H2", weight: 5, group: "" },
    { text: "L1", weight: 1, group: "" }, { text: "L2", weight: 1, group: "" },
  ];
  for (let i = 0; i < 40; i++) items.push({ text: "M" + i, weight: 3, group: "" });
  let heavy = 0, light = 0;
  for (let s = 0; s < 4000; s++) {
    const names = texts(weightedPick(items, 16, mulberry32(s)));
    heavy += names.filter((t) => t[0] === "H").length;
    light += names.filter((t) => t[0] === "L").length;
  }
  // With the w^2 mapping a weight-5 square is 25x a weight-1; even over a partial draw it dominates.
  // A flat eff() (return 1) makes heavy ~= light and trips this.
  assert.ok(heavy > light * 3, `expected heavy >> light, got heavy=${heavy} light=${light}`);
});

test("weightedPick reproduces the same card for a seed+size, differs across seeds", () => {
  const items = synth(30);
  for (const N of [4, 5]) {
    const total = N * N;
    const c1 = texts(weightedPick(items, total, mulberry32(123)));
    const c2 = texts(weightedPick(items, total, mulberry32(123)));
    assert.strictEqual(c1.length, total);
    assert.deepStrictEqual(c1, c2, `N=${N} not deterministic`);
    const c3 = texts(weightedPick(items, total, mulberry32(999)));
    assert.notDeepStrictEqual(c1, c3, `N=${N} identical across different seeds`);
  }
});

test("weightedPick keeps at most one square per group, fills the card, and does draw grouped squares", () => {
  const items = [
    { text: "A", weight: 3, group: "m" }, { text: "B", weight: 3, group: "m" },
    { text: "C", weight: 3, group: "m" }, { text: "D", weight: 2, group: "m" },
  ];
  for (let i = 5; i < 60; i++) items.push({ text: "F" + i, weight: 3, group: "" });
  let everDrewGroup = false;
  for (let s = 0; s < 500; s++) {
    const card = weightedPick(items, 25, mulberry32(s));
    assert.strictEqual(card.length, 25, `seed ${s} did not fill the card`);
    const inM = card.filter((p) => p.group === "m").length;
    assert.ok(inM <= 1, `seed ${s} drew ${inM} group-m squares`);
    if (inM === 1) everDrewGroup = true;
  }
  // guard against a bug that silently never draws grouped squares (the old test passed if so)
  assert.ok(everDrewGroup, "a grouped square was never drawn across 500 seeds");
});

test("weightedPick returns at most the pool size, and stops when a group exhausts it", () => {
  assert.strictEqual(weightedPick(synth(5), 25, mulberry32(1)).length, 5);
  const allOneGroup = [
    { text: "A", weight: 3, group: "m" }, { text: "B", weight: 3, group: "m" },
    { text: "C", weight: 3, group: "m" },
  ];
  assert.strictEqual(weightedPick(allOneGroup, 16, mulberry32(1)).length, 1);
});

test("capacity counts a group once and ungrouped squares individually", () => {
  assert.strictEqual(capacity([{ group: "" }, { group: "" }, { group: "m" }, { group: "m" }, { group: "n" }]), 4);
  assert.strictEqual(capacity([]), 0);
});

test("cardFingerprint is stable, order-sensitive and text-sensitive", () => {
  const a = [{ text: "A" }, { text: "B" }];
  assert.strictEqual(cardFingerprint(a), cardFingerprint([{ text: "A" }, { text: "B" }]));
  assert.notStrictEqual(cardFingerprint(a), cardFingerprint([{ text: "B" }, { text: "A" }]));
  assert.notStrictEqual(cardFingerprint(a), cardFingerprint([{ text: "A" }, { text: "C" }]));
  // Known-answer: the fingerprint is part of the saved-marks storage key. If this changes
  // (hash, separator, or encoding), every player's saved marks become unreachable.
  assert.strictEqual(cardFingerprint(a), "1c9u");
});

test("validSize is the single size rule; looksLikeSquares rejects markup and empty bodies", () => {
  assert.ok(validSize(4) && validSize(5));
  assert.ok(!validSize(3) && !validSize(6) && !validSize("4") && !validSize(0));
  assert.ok(looksLikeSquares("# header\nA | 3\n"));
  assert.ok(looksLikeSquares("﻿Judge bangs the gavel | 2"));
  assert.ok(!looksLikeSquares("<!doctype html><html><body>Sign in to Wi-Fi</body></html>"));
  assert.ok(!looksLikeSquares("\n  <html>"));
  assert.ok(!looksLikeSquares(""));
  assert.ok(!looksLikeSquares("  \n"));
  assert.ok(!looksLikeSquares(null));
});

test("readSeed / readSize parse URLs, with seed 0 present and out-of-range size absent", () => {
  assert.strictEqual(readSeed("?seed=0", ""), 0);          // 0 is a real seed
  assert.strictEqual(readSeed("?seed=42&size=4", ""), 42);
  assert.strictEqual(readSeed("", "#7"), 7);
  assert.strictEqual(readSeed("?size=5", "#nope"), null);
  assert.strictEqual(readSeed("", ""), null);
  // seeds are 32-bit: an oversized value wraps here, so every caller compares the same number
  assert.strictEqual(readSeed("?seed=4294967296", ""), 0);
  assert.strictEqual(readSeed("?seed=4294967301", ""), 5);
  assert.strictEqual(readSeed("", "#4294967301"), 5);
  assert.strictEqual(readSeed("?seed=4294967295", ""), 4294967295);
  assert.strictEqual(readSize("?size=4"), 4);
  assert.strictEqual(readSize("?size=5"), 5);
  assert.strictEqual(readSize("?size=3"), 0);              // out of range
  assert.strictEqual(readSize("?seed=1"), 0);              // absent
  // strict in both forms: trailing junk is not a number
  assert.strictEqual(readSeed("?seed=12abc", ""), null);
  assert.strictEqual(readSeed("?seed=12abc", "#7"), 7);    // falls through to a valid hash
  assert.strictEqual(readSeed("?size=4&seed=9", ""), 9);
  assert.strictEqual(readSize("?size=4x"), 0);
  assert.strictEqual(readSize("?size=45"), 0);
  assert.strictEqual(readSize("?seed=1&size=5"), 5);
});

test("encodeMarks / decodeMarks round-trip; decode rejects wrong length or non-string", () => {
  const m = [true, false, true, true];
  assert.strictEqual(encodeMarks(m), "1011");
  assert.deepStrictEqual(decodeMarks("1011", 4), m);
  assert.strictEqual(decodeMarks("101", 4), null);
  assert.strictEqual(decodeMarks(null, 4), null);
  assert.strictEqual(decodeMarks("xxxx", 4), null);        // right length, not a marks string
  assert.strictEqual(decodeMarks("10 1", 4), null);
});

test("resolveStart: a ?seed= link opens that card; every other visit deals a fresh default card", () => {
  assert.strictEqual(DEFAULT_SIZE, 4);
  // no seed in the URL -> a fresh random card (seed null) at the default size
  assert.deepStrictEqual(resolveStart(null, 0), { seed: null, size: 4 });
  // a ?seed= link opens that exact card; ?size= sets the size, default 4
  assert.deepStrictEqual(resolveStart(9, 0), { seed: 9, size: 4 });
  assert.deepStrictEqual(resolveStart(9, 5), { seed: 9, size: 5 });
  assert.deepStrictEqual(resolveStart(0, 4), { seed: 0, size: 4 });   // seed 0 is a real seed
  // ?size= on a bare visit sets the size but still deals a fresh random card (no resume)
  assert.deepStrictEqual(resolveStart(null, 4), { seed: null, size: 4 });
  assert.deepStrictEqual(resolveStart(null, 5), { seed: null, size: 5 });
  // junk sizes fall back to the default rather than leaking through
  assert.deepStrictEqual(resolveStart(null, 3), { seed: null, size: 4 });
  assert.deepStrictEqual(resolveStart(9, 9), { seed: 9, size: 4 });
});

test("touchIndex moves a key to most-recent and evicts the oldest beyond the cap", () => {
  assert.deepStrictEqual(touchIndex([], "a", 3), { index: ["a"], evicted: [] });
  assert.deepStrictEqual(touchIndex(["a", "b", "c"], "a", 3), { index: ["b", "c", "a"], evicted: [] });
  assert.deepStrictEqual(touchIndex(["a", "b", "c"], "d", 3), { index: ["b", "c", "d"], evicted: ["a"] });
  // an over-full index (cap lowered, or corrupted) is trimmed in one go, never evicting the touched key
  assert.deepStrictEqual(touchIndex(["a", "b", "c", "d"], "e", 2), { index: ["d", "e"], evicted: ["a", "b", "c"] });
  const src = ["a", "b"];
  touchIndex(src, "c", 1);
  assert.deepStrictEqual(src, ["a", "b"], "input index must not be mutated");
});

test("adoptIndex treats untracked legacy keys as oldest and caps the result", () => {
  assert.deepStrictEqual(adoptIndex(["x"], [], 3), { index: ["x"], evicted: [] });
  assert.deepStrictEqual(adoptIndex(["x"], ["l1", "l2"], 3), { index: ["l1", "l2", "x"], evicted: [] });
  // legacy keys go first, so they are evicted before any tracked (live) card
  assert.deepStrictEqual(adoptIndex(["x", "y"], ["l1", "l2"], 3), { index: ["l2", "x", "y"], evicted: ["l1"] });
  // already-tracked keys are not duplicated
  assert.deepStrictEqual(adoptIndex(["x"], ["x", "l1"], 3), { index: ["l1", "x"], evicted: [] });
});

test("parseSquares handles weights, groups, blanks, bad input and duplicates", () => {
  const warn = [];
  const out = parseSquares(
    [
      "# a comment",
      "",
      "Good | 4",
      "Defaulted",
      "Grouped | 2 | murder",
      "Bad weight | 9",
      "Float | 3.9",
      "Good | 2",            // duplicate text
    ].join("\n"),
    (m) => warn.push(m)
  );
  assert.deepStrictEqual(out, [
    { text: "Good", weight: 4, group: "" },
    { text: "Defaulted", weight: 3, group: "" },
    { text: "Grouped", weight: 2, group: "murder" },
    { text: "Bad weight", weight: 3, group: "" },
    { text: "Float", weight: 3, group: "" },
  ]);
  assert.strictEqual(warn.length, 3); // bad weight, float, duplicate
  assert.ok(warn.some((w) => /invalid weight "9"/.test(w)));
  assert.ok(warn.some((w) => /duplicate square "Good"/.test(w)));
});

test("parseSquares tolerates a UTF-8 BOM and CRLF line endings (a save from a Windows editor)", () => {
  const warn = [];
  const out = parseSquares("﻿# header comment\r\nFirst | 4\r\n\r\nSecond | 2 | G\r\n", (m) => warn.push(m));
  assert.deepStrictEqual(out, [
    { text: "First", weight: 4, group: "" },
    { text: "Second", weight: 2, group: "g" },
  ]);
  assert.deepStrictEqual(warn, []);
  // a BOM directly in front of a square must not become part of its text
  assert.deepStrictEqual(parseSquares("﻿Only | 3", () => {}), [{ text: "Only", weight: 3, group: "" }]);
});

test("parseSquares: null-proto names, case-insensitive dups, empty text and extra fields", () => {
  const warn = [];
  const out = parseSquares(
    [
      "Constructor | 3",      // must NOT be a phantom duplicate (Object.prototype)
      "__proto__",            // same
      "| 3",                  // weight but no text -> warn + skip
      "B | 2 | G | extra",    // extra field -> warn; group lower-cased
      "Dup",
      "dup",                  // case-insensitive duplicate -> warn + skip
    ].join("\n"),
    (m) => warn.push(m)
  );
  assert.deepStrictEqual(out, [
    { text: "Constructor", weight: 3, group: "" },
    { text: "__proto__", weight: 3, group: "" },
    { text: "B", weight: 2, group: "g" },
    { text: "Dup", weight: 3, group: "" },
  ]);
  assert.ok(warn.some((w) => /no square text/.test(w)));
  assert.ok(warn.some((w) => /extra field/.test(w)));
  assert.ok(warn.some((w) => /duplicate square "dup"/.test(w)));
});

test("parseSquares: squares differing only in internal spacing are duplicates; kept text is as written", () => {
  const warn = [];
  const out = parseSquares(["Gertie  mentioned | 2", "Gertie mentioned", "Gertie\tmentioned"].join("\n"), (m) => warn.push(m));
  // the first one wins and its text is NOT collapsed — only the comparison key is normalised
  assert.deepStrictEqual(out, [{ text: "Gertie  mentioned", weight: 2, group: "" }]);
  assert.strictEqual(warn.length, 2);
  assert.ok(warn.some((w) => /line 2: duplicate square "Gertie mentioned"/.test(w)));
  assert.ok(warn.some((w) => /line 3: duplicate square "Gertie\tmentioned"/.test(w)));
});

test("parseSquares: squares differing only in curly vs straight quotes are duplicates; kept text is as written", () => {
  const warn = [];
  const out = parseSquares(
    ["It\u2019s a trap", "It's a trap", "\u201CHello, Beautiful!\u201D", "\"Hello, Beautiful!\"", "\u2018Quoted\u2019", "'Quoted'"].join("\n"),
    (m) => warn.push(m)
  );
  assert.deepStrictEqual(out, [
    { text: "It\u2019s a trap", weight: 3, group: "" },
    { text: "\u201CHello, Beautiful!\u201D", weight: 3, group: "" },
    { text: "\u2018Quoted\u2019", weight: 3, group: "" },
  ]);
  assert.strictEqual(warn.length, 3);
  assert.ok(warn.some((w) => /line 2: duplicate square "It's a trap"/.test(w)));
  assert.ok(warn.some((w) => /line 4: duplicate square/.test(w)));
  assert.ok(warn.some((w) => /line 6: duplicate square/.test(w)));
  // genuinely different squares are still distinct
  assert.strictEqual(parseSquares("Its a trap\nIt's a trap\nIt's atrap", () => {}).length, 3);
});

test("hasWin detects every line at N=4 and N=5 and no false positives", () => {
  for (const N of [4, 5]) {
    const total = N * N;
    const blank = () => new Array(total).fill(false);
    assert.ok(!hasWin(blank(), N), `empty board won at N=${N}`);

    for (let r = 0; r < N; r++) {
      const m = blank(); for (let c = 0; c < N; c++) m[r * N + c] = true;
      assert.ok(hasWin(m, N), `row ${r} missed at N=${N}`);
    }
    for (let c = 0; c < N; c++) {
      const m = blank(); for (let r = 0; r < N; r++) m[r * N + c] = true;
      assert.ok(hasWin(m, N), `col ${c} missed at N=${N}`);
    }
    const d = blank(); for (let k = 0; k < N; k++) d[k * N + k] = true;
    assert.ok(hasWin(d, N), `diagonal missed at N=${N}`);
    const a = blank(); for (let k = 0; k < N; k++) a[k * N + (N - 1 - k)] = true;
    assert.ok(hasWin(a, N), `anti-diagonal missed at N=${N}`);

    // near-miss: a full row minus one cell
    const nm = blank(); for (let c = 0; c < N - 1; c++) nm[c] = true;
    assert.ok(!hasWin(nm, N), `near-miss won at N=${N}`);
    // near-misses on the other three line types
    const nc = blank(); for (let r = 1; r < N; r++) nc[r * N] = true;
    assert.ok(!hasWin(nc, N), `column near-miss won at N=${N}`);
    const nd = blank(); for (let k = 0; k < N - 1; k++) nd[k * N + k] = true;
    assert.ok(!hasWin(nd, N), `diagonal near-miss won at N=${N}`);
    const na = blank(); for (let k = 1; k < N; k++) na[k * N + (N - 1 - k)] = true;
    assert.ok(!hasWin(na, N), `anti-diagonal near-miss won at N=${N}`);
    // heavily marked board with a hole in every row, column and diagonal: still no line
    const holes = new Array(total).fill(true);
    for (let k = 0; k < N; k++) holes[k * N + ((k + 1) % N)] = false;   // one hole per row and per column
    holes[0] = false; holes[N - 1] = false;                              // and break both diagonals
    assert.ok(!hasWin(holes, N), `board with a hole in every line won at N=${N}`);
    assert.ok(hasWin(new Array(total).fill(true), N), `full board missed at N=${N}`);
  }
});

// --- scripts/lint-squares.js: run it against temp files and check each failure path ---
const LINT = path.join(__dirname, "..", "scripts", "lint-squares.js");
function lint(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pmb-lint-"));
  const file = path.join(dir, "squares.txt");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  try {
    return spawnSync(process.execPath, [LINT, file], { encoding: "utf8" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const plain = (n) => Array.from({ length: n }, (_, i) => "Square " + i + " | 3");

test("lint-squares passes a valid list and the real squares.txt", () => {
  const ok = lint(plain(25));
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /OK: 25 squares/);
  const real = spawnSync(process.execPath, [LINT], { encoding: "utf8" });
  assert.strictEqual(real.status, 0, real.stderr);
});

test("lint-squares fails on low capacity, a one-member group, an over-long square and parser warnings", () => {
  const few = lint(plain(24));
  assert.strictEqual(few.status, 1);
  assert.match(few.stderr, /capacity 24/);

  // 25 lines, but two share a group, so capacity is 24
  const grouped = lint(plain(23).concat(["A | 3 | g", "B | 3 | g"]));
  assert.strictEqual(grouped.status, 1);
  assert.match(grouped.stderr, /capacity 24/);

  const lonely = lint(plain(25).concat(["Solo | 3 | typo"]));
  assert.strictEqual(lonely.status, 1);
  assert.match(lonely.stderr, /group "typo" has only 1 member/);

  const words = (len) => "ab ".repeat(len).slice(0, len - 1) + "c";   // short words, exactly len chars
  const long = lint(plain(25).concat([words(43)]));
  assert.strictEqual(long.status, 1);
  assert.match(long.stderr, /is 43 chars/);
  assert.strictEqual(lint(plain(25).concat([words(42)])).status, 0);   // boundary: 42 is allowed

  // one unbreakable word wider than a phone cell gets split mid-word; total length can't see that
  const wordy = lint(plain(25).concat(["Supercalifragilistic plea"]));
  assert.strictEqual(wordy.status, 1);
  assert.match(wordy.stderr, /word "Supercalifragilistic" is 20 chars/);
  assert.strictEqual(lint(plain(25).concat(["strangulation is-hyphenated-words-fine"])).status, 0);   // 13 is allowed; hyphens break
  const fourteen = lint(plain(25).concat(["strangulations plea"]));                   // boundary: 14 is not
  assert.strictEqual(fourteen.status, 1);
  assert.match(fourteen.stderr, /word "strangulations" is 14 chars/);

  // a square that starts with "#" would be swallowed as a comment; header comments with "|" are fine
  const hashed = lint(["# format: text | weight | group"].concat(plain(25), ["#1 suspect is innocent | 3"]));
  assert.strictEqual(hashed.status, 1);
  assert.match(hashed.stderr, /line 27: "#1 suspect is innocent \| 3" starts with "#"/);
  assert.strictEqual(lint(["# format: text | weight | group"].concat(plain(25), ["# rare ones below"])).status, 0);

  const warned = lint(plain(25).concat(["Bad weight | 9"]));
  assert.strictEqual(warned.status, 1);
  assert.match(warned.stderr, /invalid weight "9"/);
});

test("lint-squares fails a body the page would refuse whole (looksLikeSquares)", () => {
  // 25 otherwise-valid squares, but the first line starts with "<", so the page's
  // looksLikeSquares() refuses the entire body as markup and every visitor sees an error.
  // Capacity is fine, so without mirroring that guard the lint passes and the deploy ships it.
  const markupFirst = lint(["<Objection!> shouted | 3"].concat(plain(24)));
  assert.strictEqual(markupFirst.status, 1, markupFirst.stdout + markupFirst.stderr);
  assert.match(markupFirst.stderr, /the page would refuse the whole list/);
  // a normal list (first line is ordinary text) is unaffected
  assert.strictEqual(lint(plain(25)).status, 0);
});

// --- Coverage: pin behaviours that surviving mutations / untested paths left unguarded ---
// (TODO perry-mason-bingo 3, 10, 11)

test("parseSquares pins the weight bounds: 1 and 5 are kept, 0 and 6 default to 3", () => {
  const warn = [];
  const out = parseSquares(["Min | 1", "Max | 5", "Zero | 0", "Six | 6"].join("\n"), (m) => warn.push(m));
  assert.deepStrictEqual(out, [
    { text: "Min", weight: 1, group: "" },   // n <= 5 && n >= 1 boundary: 1 accepted, not defaulted
    { text: "Max", weight: 5, group: "" },   // 5 accepted, not defaulted
    { text: "Zero", weight: 3, group: "" },  // 0 is below the floor -> default 3 + warn
    { text: "Six", weight: 3, group: "" },   // 6 is above the ceiling -> default 3 + warn
  ]);
  assert.ok(warn.some((w) => /invalid weight "0"/.test(w)));
  assert.ok(warn.some((w) => /invalid weight "6"/.test(w)));
});

test("parseSquares: a blank weight with a group keeps the group and defaults the weight", () => {
  // "text |  | group" — parts[1] is empty, so the weight branch is skipped (default 3) but the
  // group field is still read and lower-cased. No warning.
  const warn = [];
  const out = parseSquares("Objection | | Murder", (m) => warn.push(m));
  assert.deepStrictEqual(out, [{ text: "Objection", weight: 3, group: "murder" }]);
  assert.deepStrictEqual(warn, []);
});

test("parseSquares default onWarn is callable when no callback is passed", () => {
  const orig = console.warn, seen = [];
  console.warn = (m) => seen.push(m);
  try {
    const out = parseSquares("Good | 3\nBad | 9");   // no onWarn arg -> falls back to console.warn
    assert.deepStrictEqual(out, [
      { text: "Good", weight: 3, group: "" },
      { text: "Bad", weight: 3, group: "" },
    ]);
  } finally {
    console.warn = orig;
  }
  assert.ok(seen.some((m) => /invalid weight "9"/.test(m)), "default onWarn should have logged");
});

test("capacity uses a null-proto map, so a group named __proto__/constructor counts normally", () => {
  assert.strictEqual(capacity([{ group: "__proto__" }, { group: "__proto__" }, { group: "x" }]), 2);
  assert.strictEqual(capacity([{ group: "constructor" }, { group: "constructor" }]), 1);
});

test("cardFingerprint depends on the square text only, not weight or group", () => {
  const a = [{ text: "A", weight: 1, group: "" }, { text: "B", weight: 1, group: "" }];
  const b = [{ text: "A", weight: 5, group: "g" }, { text: "B", weight: 3, group: "h" }];
  assert.strictEqual(cardFingerprint(a), cardFingerprint(b));
});

test("readSeed/readSize match the whole param name, not a suffix, and tolerate undefined", () => {
  assert.strictEqual(readSeed("?xseed=5", ""), null);     // "xseed" is not "seed"
  assert.strictEqual(readSize("?xsize=4"), 0);            // "xsize" is not "size"
  assert.strictEqual(readSeed("", "#12x"), null);         // hash must be all digits (anchored)
  assert.strictEqual(readSeed(undefined, undefined), null); // || "" guards: no throw on undefined
  assert.strictEqual(readSize(undefined), 0);
});

test("decodeMarks rejects a string longer than the board, not only a short one", () => {
  assert.strictEqual(decodeMarks("10111", 4), null);      // length 5 != 4
  assert.strictEqual(decodeMarks("1111", 4).length, 4);   // exact length still accepted
});

test("resolveStart treats an undefined seed as no link (fresh card), like null", () => {
  assert.deepStrictEqual(resolveStart(undefined, 5), { seed: null, size: 5 });
  assert.deepStrictEqual(resolveStart(undefined, 0), { seed: null, size: 4 });
});

test("adoptIndex de-duplicates repeats within the found list", () => {
  assert.deepStrictEqual(adoptIndex([], ["a", "a", "b"], 3), { index: ["a", "b"], evicted: [] });
});

test("lint-squares passes a healthy two-member group and flags a __proto__-named one-member group", () => {
  // A valid 2-member group with enough other squares must PASS (no prior test pinned the pass path).
  const okGroup = lint(plain(24).concat(["Shot | 3 | method", "Poisoned | 3 | method"]));
  assert.strictEqual(okGroup.status, 0, okGroup.stdout + okGroup.stderr);
  // The one-member-group check uses a null-proto map, so a group named "__proto__" is still caught.
  const proto = lint(plain(25).concat(["Solo | 3 | __proto__"]));
  assert.strictEqual(proto.status, 1, proto.stdout + proto.stderr);
  assert.match(proto.stderr, /group "__proto__" has only 1 member/);
});
