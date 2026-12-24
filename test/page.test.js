"use strict";
// Smoke tests for the inline UI script in index.html. bingo.test.js covers the pure engine; this
// file loads the real page script against a small DOM stub so that a syntax error, a renamed
// element id, or a regression in the page's state handling fails CI instead of reaching players.
// The stub implements only what the script uses — it is not a browser, and layout/CSS is out of scope.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const Bingo = require("../bingo.js");

const ROOT = path.join(__dirname, "..");
const HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const SQUARES_TXT = fs.readFileSync(path.join(ROOT, "squares.txt"), "utf8");
const ORIGIN = "https://example.test/";

const inline = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const IDS = [...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);

function makeElement(tag) {
  const classes = new Set();
  const el = {
    tagName: tag, children: [], parent: null, attrs: {}, dataset: {}, listeners: {},
    textContent: "", disabled: false, type: "",
    style: { setProperty() {} },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
    },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
    appendChild(child) { child.parent = el; el.children.push(child); return child; },
    closest(sel) {
      const cls = sel.replace(/^\./, "");
      for (let n = el; n; n = n.parent) if (n.classList.contains(cls)) return n;
      return null;
    },
  };
  Object.defineProperty(el, "className", {
    get: () => [...classes].join(" "),
    set: (v) => { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
  });
  Object.defineProperty(el, "innerHTML", {
    get: () => "",
    set: (v) => { assert.strictEqual(v, "", "the page only ever clears innerHTML"); el.children = []; },
  });
  return el;
}

// Build a page: run the inline script against the stub. opts.url is the address visited;
// opts.storage is a plain object used as localStorage (shared across "reloads" when passed again);
// opts.fetch replaces the squares.txt response; opts.bingo: false simulates bingo.js failing to load.
async function openPage(opts = {}) {
  const store = opts.storage || {};
  const blocked = () => { if (opts.storageBlocked) throw new Error("SecurityError: storage is blocked"); };
  const els = {};
  IDS.forEach((id) => { els[id] = makeElement("div"); els[id].id = id; });
  // the static markup's nesting that the script relies on: cells live in #grid
  const body = makeElement("body");
  const timers = new Map();
  let nextTimer = 1;
  const logged = [];
  const loc = {
    href: new URL(opts.url || "", ORIGIN).href,
    get search() { return new URL(loc.href).search; },
    get hash() { return new URL(loc.href).hash; },
    set hash(v) { const u = new URL(loc.href); u.hash = v; loc.href = u.href; },
  };
  const win = {
    listeners: {},
    confirm: (msg) => { page.confirms.push(msg); return opts.confirm ? opts.confirm(msg) : true; },
    print() { page.printed++; },
    addEventListener(type, fn) { (win.listeners[type] = win.listeners[type] || []).push(fn); },
  };
  if (opts.bingo !== false) win.Bingo = Bingo;
  const page = {
    els, body, store, loc, win, logged,
    fetches: 0, printed: 0, confirms: [],
    press(el, key, repeat) {
      let prevented = false;
      for (let n = el; n; n = n.parent) (n.listeners.keydown || []).forEach((fn) => fn({ target: el, key, repeat: !!repeat, preventDefault() { prevented = true; } }));
      return prevented;
    },
    marked: () => page.cells().filter((c) => c.classList.contains("marked")).length,
    fire(type, ev) { (win.listeners[type] || []).forEach((fn) => fn(ev || {})); },
    cells: () => els.grid.children.filter((c) => c.classList.contains("cell")),
    click(el) {
      if (el.disabled) return;   // a disabled button swallows the click, as in a browser
      for (let n = el; n; n = n.parent) (n.listeners.click || []).forEach((fn) => fn({ target: el, preventDefault() {} }));
    },
    // Fire pending timers; with maxMs, only those due within that many ms (time itself is not simulated).
    runTimers(maxMs) {
      const due = [...timers].filter(([, t]) => maxMs === undefined || t.ms <= maxMs);
      due.forEach(([id]) => timers.delete(id));
      due.forEach(([, t]) => t.fn());
    },
    delays: () => [...timers.values()].map((t) => t.ms).sort((a, b) => a - b),
    settle: () => new Promise((r) => setImmediate(r)),
    async popTo(url) { loc.href = new URL(url, ORIGIN).href; (win.listeners.popstate || []).forEach((fn) => fn({})); },
  };
  const env = {
    window: win,
    document: {
      body,
      getElementById: (id) => els[id] || null,
      createElement: (tag) => makeElement(tag),
    },
    location: loc,
    history: {
      pushState(_s, _t, url) { if (opts.historyThrows) throw new Error("SecurityError"); loc.href = new URL(url, loc.href).href; page.pushes = (page.pushes || 0) + 1; },
      replaceState(_s, _t, url) { if (opts.historyThrows) throw new Error("SecurityError"); loc.href = new URL(url, loc.href).href; },
    },
    localStorage: {
      // storageFull: writes throw (quota). storageBlocked: every access throws (site data blocked in Safari).
      getItem: (k) => { blocked(); return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: (k, v) => { blocked(); if (opts.storageFull) throw new Error("QuotaExceededError"); store[k] = String(v); },
      removeItem: (k) => { blocked(); delete store[k]; },
      key: (i) => { blocked(); return Object.keys(store)[i] || null; },
      get length() { blocked(); return Object.keys(store).length; },
    },
    navigator: opts.navigator || {},
    // seeded, so the cards dealt in these tests are the same on every run and a failure reproduces
    Math: Object.assign(Object.create(Math), { random: Bingo.mulberry32(opts.rng === undefined ? 20261127 : opts.rng) }),
    fetch: (...args) => {
      page.fetches++;
      page.fetchArgs = args;
      return opts.fetch ? opts.fetch(...args) : Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(SQUARES_TXT) });
    },
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    console: { error: (...a) => logged.push(a.join(" ")), warn() {}, log() {} },
    Bingo: opts.bingo === false ? undefined : Bingo,
  };
  new Function(...Object.keys(env), inline[0])(...Object.values(env));
  await page.settle();
  await page.settle();
  return page;
}
const pressed = (el) => el.getAttribute("aria-pressed");
const markRow = (page, row, n) => { for (let c = 0; c < n; c++) page.click(page.cells()[row * n + c]); };
const failFetch = () => Promise.reject(new Error("network down"));

test("index.html has exactly one inline script and it parses", () => {
  assert.strictEqual(inline.length, 1);
  assert.doesNotThrow(() => new Function(inline[0]));
  // the deploy job rewrites exactly this attribute; if it is reworded the publish step fails
  assert.match(HTML, /<script src="bingo\.js\?v=[^"]+"><\/script>/);
});

test("first visit deals a 4x4 card, enables the controls and remembers the card", async () => {
  const p = await openPage();
  assert.strictEqual(p.cells().length, 16);
  assert.strictEqual(p.els.rowword.textContent, "Four");
  assert.strictEqual(pressed(p.els.size4), "true");
  assert.strictEqual(pressed(p.els.size5), "false");
  for (const id of ["size4", "size5", "new", "clear", "print", "copylink"]) assert.strictEqual(p.els[id].disabled, false, id);
  const seed = Bingo.readSeed(p.loc.search, "");
  assert.ok(seed > 0, "the URL carries the dealt seed");
  assert.strictEqual(Bingo.readSize(p.loc.search), 4);
  assert.strictEqual(p.store.pmb_last, undefined, "the last card is no longer remembered for resume");
  assert.strictEqual(p.els.cardno.textContent, "Card #" + seed);
  assert.strictEqual(p.store.pmb_squares, SQUARES_TXT, "the good list is cached for offline reloads");
  assert.deepStrictEqual(p.logged, []);
  // README promises squares.txt is always revalidated; without this a deploy can serve a stale list
  assert.strictEqual(p.fetchArgs[0], "squares.txt");
  assert.strictEqual(p.fetchArgs[1].cache, "no-cache");
  // squares are operable from the keyboard and announced as buttons
  for (const c of p.cells()) {
    assert.strictEqual(c.getAttribute("role"), "button");
    assert.strictEqual(c.getAttribute("tabindex"), "0");
  }
});

test("a ?seed=0 link opens card 0, not a random card", async () => {
  const p = await openPage({ url: "?seed=0&size=4" });
  assert.strictEqual(p.els.cardno.textContent, "Card #0");
  assert.strictEqual(Bingo.readSeed(p.loc.search, ""), 0);
});

test("a size switch adds a history entry, so Back undoes it", async () => {
  const p = await openPage();
  const before = p.pushes || 0;
  p.click(p.els.size5);
  assert.strictEqual(p.cells().length, 25);
  assert.strictEqual(p.pushes, before + 1);
});

test("clearing a card's marks drops it from the saved-marks index", async () => {
  const p = await openPage();
  p.click(p.cells()[4]);
  assert.strictEqual(JSON.parse(p.store.pmb_marks_index).length, 1);
  p.click(p.els.clear);
  assert.deepStrictEqual(JSON.parse(p.store.pmb_marks_index), [], "a cleared card must not use up the 24-card cap");
});

test("static markup the script cannot vouch for: stats path, non-blocking fonts, no-JS and print", () => {
  // every ?seed= URL is counted as one page (README: "all cards are counted as one page")
  assert.match(HTML, /data-goatcounter-settings='\{"path": "\/"\}'/);
  // web fonts must not block first paint: loaded as a print sheet and switched on, with a no-JS twin
  assert.match(HTML, /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/[^"]+" media="print" onload="this\.media='all'">/);
  assert.match(HTML, /<noscript><link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/[^"]+"><\/noscript>/);
  // with scripts off: the "Dealing…" line is hidden and the controls do not look live
  assert.match(HTML, /<noscript><style>\.js-only\{\s*display:none/);
  assert.match(HTML, /<p class="loaderr js-only">Dealing the card/);
  for (const id of ["size4", "size5", "new", "clear", "print", "copylink"]) {
    assert.match(HTML, new RegExp('<button[^>]*\\bid="' + id + '"[^>]*\\bdisabled\\b[^>]*>'), id + " starts disabled in the markup");
  }
  // print shows the title once: the card header carries it, so the masthead is hidden
  const printCss = HTML.slice(HTML.indexOf("@media print{"));
  assert.match(printCss.slice(0, 600), /\.masthead[^{]*\{\s*display:none/);
});

test("a win flashes the overlay once, keeps the border, and is not replayed on reload", async () => {
  const p = await openPage();
  markRow(p, 0, 3);
  assert.ok(!p.body.classList.contains("won"));
  p.click(p.cells()[3]);
  assert.ok(p.body.classList.contains("won"));
  assert.ok(p.body.classList.contains("celebrate"));
  assert.strictEqual(p.els.winlive.textContent, "Bingo! Court is adjourned.");
  p.click(p.cells()[5]);                                   // still won: the overlay is neither restarted nor cut short
  assert.ok(p.body.classList.contains("celebrate"));
  p.runTimers();
  assert.ok(!p.body.classList.contains("celebrate"), "overlay fades on its own");
  assert.ok(p.body.classList.contains("won"), "the border is the lasting indicator");
  p.click(p.cells()[6]);                                   // playing on after the fade: still won, not a new win
  assert.ok(!p.body.classList.contains("celebrate"), "the overlay fires once per win, not on every later mark");

  const again = await openPage({ url: p.loc.href, storage: p.store });   // reload the won card
  assert.strictEqual(again.cells().filter((c) => c.classList.contains("marked")).length, 6);
  assert.ok(again.body.classList.contains("won"));
  assert.ok(!again.body.classList.contains("celebrate"), "a restored win must not re-cover the card");
  assert.strictEqual(again.els.winlive.textContent, "");

  again.click(again.cells()[0]);                            // unmark a winning square
  assert.ok(!again.body.classList.contains("won"));
  again.click(again.cells()[0]);                            // and win again: this one is a real transition
  assert.ok(again.body.classList.contains("celebrate"));
});

// A card is re-dealt from the seed and the CURRENT squares.txt, so a list edit changes the squares
// under the same "Card #N" and the marks (keyed to the old squares) cannot come back. The player
// must be told, not left with a silently blank, different card.
const EDITED_TXT = SQUARES_TXT + "\nA brand new square for this test | 3\n";
const servesEdited = () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(EDITED_TXT) });
const cardTexts = (page) => page.cells().map((c) => c.children[0].textContent);

test("opening a card whose marks a list edit has orphaned tells the player, once", async () => {
  const first = await openPage();
  const before = cardTexts(first);
  first.click(first.cells()[2]);
  first.click(first.cells()[9]);

  const back = await openPage({ storage: first.store, fetch: servesEdited });   // bare revisit, edited list
  assert.notDeepStrictEqual(cardTexts(back), before, "test premise: the edit changes this card");
  assert.strictEqual(back.marked(), 0);
  assert.match(back.els.copymsg.textContent, /squares list was updated/i);
  assert.match(back.els.copymsg.textContent, /earlier marks can.t be shown on it/i);

  const again = await openPage({ storage: back.store, fetch: servesEdited });   // next visit, same list
  assert.strictEqual(again.els.copymsg.textContent, "", "the notice is shown once, not on every visit");
});

test("the notice only claims lost marks when marks were actually lost", async () => {
  // never marked: the card changes with the list, but nothing of the player's is gone
  const looked = await openPage();
  const unmarked = await openPage({ storage: looked.store, fetch: servesEdited });
  assert.strictEqual(unmarked.els.copymsg.textContent, "");

  // the list changes and then changes back: the marks return with the card, so nothing was lost
  const first = await openPage();
  first.click(first.cells()[2]);
  first.click(first.cells()[9]);
  const edited = await openPage({ storage: first.store, fetch: servesEdited });
  assert.strictEqual(edited.marked(), 0);
  edited.click(edited.cells()[0]);             // play the changed card too, so both versions have saved marks
  const reverted = await openPage({ storage: edited.store });
  assert.strictEqual(reverted.marked(), 2, "the original card and its marks are back");
  assert.strictEqual(reverted.els.copymsg.textContent, "", "no claim that marks could not be kept");
});

test("resuming with an unchanged list restores the marks and shows no notice", async () => {
  const first = await openPage();
  first.click(first.cells()[2]);
  const back = await openPage({ storage: first.store });
  assert.strictEqual(back.marked(), 1);
  assert.strictEqual(back.els.copymsg.textContent, "");
});

test("the notice follows the card's own marks: a reload, or a saved link to an earlier card", async () => {
  const first = await openPage();
  first.click(first.cells()[2]);
  const reload = await openPage({ url: first.loc.href, storage: first.store, fetch: servesEdited });   // reload at its ?seed= address
  assert.strictEqual(reload.marked(), 0);
  assert.match(reload.els.copymsg.textContent, /squares list was updated/i);
  const again = await openPage({ url: reload.loc.href, storage: reload.store, fetch: servesEdited });
  assert.strictEqual(again.els.copymsg.textContent, "", "shown once");

  // an earlier marked card that is no longer the "last" card, reopened from its saved link
  const a = await openPage();
  a.click(a.cells()[5]);
  const linkToA = a.loc.href;
  a.click(a.els.new);                          // move on to another card and play it
  a.click(a.cells()[1]);
  const backToA = await openPage({ url: linkToA, storage: a.store, fetch: servesEdited });
  assert.match(backToA.els.copymsg.textContent, /squares list was updated/i);
});

test("the changed-card notice is once per loss: a second loss is announced, and two cards do not reset each other", async () => {
  // A marked -> edited (notice) -> restored (marks back) -> edited again: the marks are lost a second time
  const first = await openPage();
  first.click(first.cells()[2]);
  const edited = await openPage({ storage: first.store, fetch: servesEdited });
  assert.match(edited.els.copymsg.textContent, /squares list was updated/i);
  const restored = await openPage({ storage: edited.store });
  assert.strictEqual(restored.marked(), 1);
  const editedAgain = await openPage({ storage: restored.store, fetch: servesEdited });
  assert.match(editedAgain.els.copymsg.textContent, /squares list was updated/i, "a second loss must not be silent");

  // two different marked cards, both orphaned by one edit, each opened twice from its saved link
  const a = await openPage();
  a.click(a.cells()[5]);
  const linkA = a.loc.href;
  a.click(a.els.new);
  a.click(a.cells()[1]);
  const linkB = a.loc.href;
  const seen = [];
  for (const link of [linkA, linkB, linkA, linkB]) {
    const p = await openPage({ url: link, storage: a.store, fetch: servesEdited });
    seen.push(p.els.copymsg.textContent !== "");
  }
  assert.deepStrictEqual(seen, [true, true, false, false]);
});

test("no changed-card notice where no marks of this card and size exist", async () => {
  // marks saved before fingerprints existed (no fingerprint in the key) are not evidence of a list edit
  const legacy = await openPage({ storage: { pmb_marks_77_4: "1000000000000000" }, fetch: servesEdited });
  assert.strictEqual(legacy.els.copymsg.textContent, "", "a pre-fingerprint key is not an orphan");
  const first = await openPage();
  first.click(first.cells()[0]);
  const firstSeed = Bingo.readSeed(first.loc.search, "");
  const linked = await openPage({ url: "?seed=4242&size=4", storage: first.store, fetch: servesEdited });
  assert.strictEqual(linked.els.copymsg.textContent, "", "someone else's card");
  const other = await openPage({ url: "?seed=" + firstSeed + "&size=5", storage: first.store });   // same seed, other size, list unchanged
  assert.strictEqual(other.cells().length, 25);
  assert.strictEqual(other.els.copymsg.textContent, "", "4x4 marks say nothing about the 5x5 card");
});

test("a bare visit always deals a fresh 4x4, ignoring any earlier card; a ?seed= link still opens that card", async () => {
  // even with a 5x5 card remembered from before, a bare visit deals fresh at the default 4x4
  const bare = await openPage({ storage: { pmb_last: "77_5" } });
  assert.strictEqual(bare.cells().length, 16, "default 4x4, not the remembered 5x5");
  assert.strictEqual(bare.els.rowword.textContent, "Four");
  const freshSeed = Bingo.readSeed(bare.loc.search, "");
  assert.ok(freshSeed > 0, "a real seed is dealt");
  assert.notStrictEqual(freshSeed, 77, "a fresh random card, not the remembered one");
  assert.strictEqual(bare.store.pmb_last, undefined, "the stale resume key is cleared, not written");

  // a shared ?seed= link still opens that exact card, at its size
  const link = await openPage({ url: "?seed=12345&size=5", storage: { pmb_last: "77_5" } });
  assert.strictEqual(link.cells().length, 25);
  assert.strictEqual(Bingo.readSeed(link.loc.search, ""), 12345);
  link.click(link.cells()[7]);
  assert.strictEqual(link.store.pmb_last, undefined, "playing a card no longer writes a resume key");
});

test("marks persist per card; New card and Back restore the right one; size switch keeps the seed", async () => {
  const p = await openPage();
  const first = p.loc.href, seed = Bingo.readSeed(p.loc.search, "");
  p.click(p.cells()[2]);
  p.click(p.els.new);
  assert.strictEqual(p.pushes, 1);
  assert.notStrictEqual(Bingo.readSeed(p.loc.search, ""), seed);
  assert.strictEqual(p.cells().filter((c) => c.classList.contains("marked")).length, 0);
  await p.popTo(first);                                     // browser Back
  assert.strictEqual(p.els.cardno.textContent, "Card #" + seed);
  assert.ok(p.cells()[2].classList.contains("marked"), "marks come back with the card");

  p.click(p.els.size5);
  assert.strictEqual(p.cells().length, 25);
  assert.strictEqual(Bingo.readSeed(p.loc.search, ""), seed);
  assert.strictEqual(pressed(p.els.size5), "true");

  p.click(p.els.size4);
  p.click(p.els.clear);
  assert.strictEqual(p.cells().filter((c) => c.classList.contains("marked")).length, 0);
  assert.ok(!Object.keys(p.store).some((k) => k.startsWith("pmb_marks_" + seed + "_4_")), "cleared marks are removed from storage");
});

test("load failure shows a retry panel with disabled controls; retry recovers without parallel fetches", async () => {
  let fail = true;
  const p = await openPage({ fetch: () => (fail ? failFetch() : Promise.resolve({ ok: true, text: () => Promise.resolve(SQUARES_TXT) })) });
  assert.ok(p.els.grid.classList.contains("is-error"));
  assert.strictEqual(p.cells().length, 0);
  assert.match(p.els.grid.children[0].textContent, /Couldn’t load the squares list/);
  for (const id of ["size4", "size5", "new", "clear", "print", "copylink"]) assert.strictEqual(p.els[id].disabled, true, id);
  const retry = p.els.grid.children.find((c) => c.tagName === "button");
  assert.ok(retry, "a Try again button is offered");

  fail = false;
  const before = p.fetches;
  p.click(retry); p.click(retry); p.click(retry);
  assert.strictEqual(p.fetches, before + 1, "extra taps while loading start no further requests");
  assert.match(p.els.grid.children[0].textContent, /Loading/);
  await p.settle(); await p.settle();
  assert.strictEqual(p.cells().length, 16);
  assert.ok(!p.els.grid.classList.contains("is-error"));
  assert.strictEqual(p.els.new.disabled, false);
});

test("a failed load is announced to screen readers: the error message is an alert, and the win region is untouched", async () => {
  const p = await openPage({ fetch: failFetch });
  const msg = p.els.grid.children[0];
  assert.match(msg.textContent, /Couldn’t load the squares list/);
  assert.strictEqual(msg.getAttribute("role"), "alert", "the squares-list error is announced, not only shown");
  assert.strictEqual(p.els.winlive.textContent, "", "the win live region is not reused for the error");

  const broken = await openPage({ bingo: false });
  assert.strictEqual(broken.els.grid.children[0].getAttribute("role"), "alert", "the missing-game-code error is announced too");
});

test("offline reload falls back to the cached squares list and keeps the marks", async () => {
  const p = await openPage();
  p.click(p.cells()[4]);
  const off = await openPage({ url: p.loc.href, storage: p.store, fetch: failFetch });
  assert.strictEqual(off.cells().length, 16);
  assert.ok(off.cells()[4].classList.contains("marked"));
  assert.match(off.els.copymsg.textContent, /Offline/);
  assert.strictEqual(off.els.new.disabled, false);
});

test("a 200 response that is not the squares list is a load failure, not a card of markup", async () => {
  const portal = () => Promise.resolve({ ok: true, text: () => Promise.resolve("<!doctype html>\n" + "<p>Sign in</p>\n".repeat(30)) });
  const p = await openPage({ fetch: portal });
  assert.ok(p.els.grid.classList.contains("is-error"));
  assert.strictEqual(p.cells().length, 0);
  assert.strictEqual(p.store.pmb_squares, undefined, "junk is never cached");
  const http500 = await openPage({ fetch: () => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve("") }) });
  assert.ok(http500.els.grid.classList.contains("is-error"));
});

test("a size the list can't fill keeps the current card and says why", async () => {
  const twenty = Array.from({ length: 20 }, (_, i) => "Square " + i + " | 3").join("\n");
  const p = await openPage({ fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve(twenty) }) });
  assert.strictEqual(p.cells().length, 16);
  const href = p.loc.href;
  p.click(p.els.size5);
  assert.strictEqual(p.cells().length, 16, "the card on screen is untouched");
  assert.ok(!p.els.grid.classList.contains("is-error"));
  assert.match(p.els.copymsg.textContent, /Need at least 25 squares/);
  assert.strictEqual(pressed(p.els.size4), "true");
  assert.strictEqual(p.loc.href, href);
  assert.strictEqual(p.els.new.disabled, false);
});

test("an old #seed link opens that card and the stale hash is dropped from the URL", async () => {
  const p = await openPage({ url: "#7" });
  assert.strictEqual(p.els.cardno.textContent, "Card #7");
  assert.strictEqual(p.loc.hash, "");
  assert.strictEqual(Bingo.readSeed(p.loc.search, ""), 7);
});

test("a 200 body that is plain text but not a usable list falls back to the saved list, or offers a retry", async () => {
  const junk = () => Promise.resolve({ ok: true, text: () => Promise.resolve("Service temporarily unavailable\nPlease try again later\n") });
  const none = await openPage({ fetch: junk });
  assert.ok(none.els.grid.classList.contains("is-error"));
  assert.match(none.els.grid.children[0].textContent, /Couldn’t load the squares list/);
  assert.ok(none.els.grid.children.find((c) => c.tagName === "button"), "the player gets Try again, not a maintainer's message");
  assert.strictEqual(none.store.pmb_squares, undefined);

  const withSaved = await openPage({ fetch: junk, storage: { pmb_squares: SQUARES_TXT } });
  assert.strictEqual(withSaved.cells().length, 16);
  assert.match(withSaved.els.copymsg.textContent, /Offline/);
  assert.strictEqual(withSaved.store.pmb_squares, SQUARES_TXT, "the good copy is not overwritten by junk");
});

test("a hung request is aborted by the timeout and ends in the retry panel, or the saved list", async () => {
  const hang = (_url, o) => new Promise((_res, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted"))));
  const p = await openPage({ fetch: hang });
  assert.strictEqual(p.cells().length, 0);
  assert.ok(!p.els.grid.classList.contains("is-error"), "still waiting");
  assert.deepStrictEqual(p.delays(), [10000], "no saved list: one 10-second abort timer and nothing sooner");
  p.runTimers(9999);
  assert.ok(!p.els.grid.classList.contains("is-error"), "not given up before the 10 seconds are up");
  p.runTimers();                                            // the abort timer fires
  await p.settle(); await p.settle();
  assert.ok(p.els.grid.classList.contains("is-error"));
  assert.ok(p.els.grid.children.find((c) => c.tagName === "button"));

  const saved = await openPage({ fetch: hang, storage: { pmb_squares: SQUARES_TXT } });
  assert.deepStrictEqual(saved.delays(), [3000, 10000], "with a saved list: a 3-second soft wait, then the 10-second abort");
  saved.runTimers();
  await saved.settle(); await saved.settle();
  assert.strictEqual(saved.cells().length, 16);

  // headers arrive but the body never does: the abort must still be armed
  const bodyHang = (_url, o) => Promise.resolve({ ok: true, text: () => new Promise((_res, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted")))) });
  const b = await openPage({ fetch: bodyHang });
  assert.deepStrictEqual(b.delays(), [10000], "the timer is still pending after the headers");
  b.runTimers();
  await b.settle(); await b.settle();
  assert.ok(b.els.grid.classList.contains("is-error"));
  assert.ok(b.els.grid.children.find((c) => c.tagName === "button"));
});

test("slow connection with a saved list: play from the saved copy at 3s, and still refresh it when the list arrives", async () => {
  let arrive;
  const slow = () => new Promise((res) => { arrive = () => res({ ok: true, text: () => Promise.resolve(SQUARES_TXT + "\nA brand new square | 3\n") }); });
  const p = await openPage({ url: "?seed=11&size=4", fetch: slow, storage: { pmb_squares: SQUARES_TXT } });
  assert.strictEqual(p.cells().length, 0, "waits for the network first");
  p.runTimers(3000);                                        // the soft wait elapses; the request is NOT aborted
  assert.strictEqual(p.cells().length, 16);
  assert.match(p.els.copymsg.textContent, /Slow connection/);
  assert.deepStrictEqual(p.delays().filter((ms) => ms === 10000), [10000], "the request is still allowed to finish");
  const before = p.cells().map((c) => c.children[0].textContent);
  p.click(p.cells()[2]);

  arrive();
  await p.settle(); await p.settle();
  assert.match(p.store.pmb_squares, /A brand new square/, "the saved copy is refreshed for next time");
  assert.deepStrictEqual(p.cells().map((c) => c.children[0].textContent), before, "the card in play is not re-dealt under the player");
  assert.strictEqual(p.marked(), 1);
  assert.ok(!p.delays().includes(10000), "the abort timer is cleared once the request settles");

  // a fast answer never shows the saved-list notice
  const fast = await openPage({ storage: { pmb_squares: SQUARES_TXT } });
  assert.strictEqual(fast.cells().length, 16);
  assert.strictEqual(fast.els.copymsg.textContent, "");
  assert.deepStrictEqual(fast.delays(), []);
});

test("a ?size=5 link the list can't fill opens as 4x4 instead of dead-ending", async () => {
  const twenty = Array.from({ length: 20 }, (_, i) => "Square " + i + " | 3").join("\n");
  const p = await openPage({ url: "?seed=31&size=5", fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve(twenty) }) });
  assert.strictEqual(p.cells().length, 16);
  assert.ok(!p.els.grid.classList.contains("is-error"));
  assert.strictEqual(p.els.cardno.textContent, "Card #31");
  assert.strictEqual(pressed(p.els.size4), "true");
  assert.strictEqual(p.els.new.disabled, false);
});

test("the page still deals a card when storage or history are unusable; a build bug is labelled as one", async () => {
  const noStore = await openPage({ storageBlocked: true });   // every localStorage access throws
  assert.strictEqual(noStore.cells().length, 16);
  noStore.click(noStore.cells()[0]);
  assert.strictEqual(noStore.marked(), 1);
  assert.match(noStore.els.copymsg.textContent, /can’t be saved/);
  noStore.click(noStore.els.new);
  assert.strictEqual(noStore.cells().length, 16);

  const noHistory = await openPage({ historyThrows: true });
  assert.strictEqual(noHistory.cells().length, 16);
  noHistory.click(noHistory.els.new);
  assert.strictEqual(noHistory.cells().length, 16, "New card works even if the address can't be updated");

  // an exception inside build(): not a load failure, so no pointless Try again
  const realPick = Bingo.weightedPick;
  Bingo.weightedPick = () => { throw new Error("boom"); };
  try {
    const broken = await openPage();
    assert.match(broken.els.grid.children[0].textContent, /Something went wrong building the card/);
    assert.ok(!broken.els.grid.children.find((c) => c.tagName === "button"));
    assert.ok(broken.logged.some((l) => /failed to build the card/.test(l)));
    assert.strictEqual(broken.els.new.disabled, true);
  } finally {
    Bingo.weightedPick = realPick;
  }
});

test("the cell CSS that keeps text from being clipped is still in place", () => {
  // Layout can't run in this stub, so this pins the three rules the fix depends on. Clipped cell
  // text was fixed twice (overflow-wrap, then growing rows); measured clean in a browser at
  // 320-1200px on both boards. If you change these rules, re-measure before updating this test.
  const css = HTML.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (sel) => {
    const m = css.match(new RegExp("(?:^|})\\s*" + sel.replace(/[.:]/g, "\\$&") + "\\s*\\{([^}]*)\\}"));
    assert.ok(m, "missing CSS rule " + sel);
    return m[1];
  };
  const cell = rule(".cell");
  assert.ok(!/overflow\s*:\s*hidden/.test(cell), ".cell must not clip its text");
  assert.ok(!/aspect-ratio/.test(cell), ".cell must be free to grow taller than it is wide");
  assert.ok(!/min-height\s*:\s*0/.test(cell), ".cell must keep its content-based minimum height");
  assert.match(cell, /overflow-wrap\s*:\s*anywhere/, "long words must break rather than overflow sideways");
  assert.match(cell, /min-width\s*:\s*0/);
  assert.match(rule(".cell::before"), /padding-bottom\s*:\s*100%/, "the strut is what keeps cells square");
  assert.match(rule(".cell span"), /min-width\s*:\s*0/);
});

test("share: native sheet first, clipboard fallback, silent on dismiss, and always the card's own link", async () => {
  const calls = [];
  const url = "?seed=4242&size=5&utm_source=app#99";       // stray tracking tag and a stale hash
  const expected = ORIGIN + "?seed=4242&size=5";

  const native = await openPage({ url, navigator: { share: (d) => { calls.push(d); return Promise.resolve(); } } });
  assert.strictEqual(native.loc.href, expected, "the address bar is cleaned to the card's own link");
  native.click(native.els.copylink);
  await native.settle();
  assert.deepStrictEqual(calls, [{ title: "Perry Mason Bingo", url: expected }]);
  assert.strictEqual(native.els.copymsg.textContent, "Shared");

  const dismissed = await openPage({ url, navigator: {
    share: () => Promise.reject(Object.assign(new Error("x"), { name: "AbortError" })),
    clipboard: { writeText: () => { calls.push("clipboard"); return Promise.resolve(); } } } });
  dismissed.click(dismissed.els.copylink);
  await dismissed.settle();
  assert.strictEqual(dismissed.els.copymsg.textContent, "", "dismissing the sheet is not an error");
  assert.ok(!calls.includes("clipboard"));

  const copied = [];
  const fallback = await openPage({ url, navigator: {
    share: () => Promise.reject(new Error("NotAllowedError")),
    clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } } });
  fallback.click(fallback.els.copylink);
  await fallback.settle(); await fallback.settle();
  assert.deepStrictEqual(copied, [expected]);
  assert.strictEqual(fallback.els.copymsg.textContent, "Link copied");

  const refused = await openPage({ url, navigator: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } } });
  refused.click(refused.els.copylink);
  await refused.settle();
  assert.match(refused.els.copymsg.textContent, /Copy failed/);

  const bare = await openPage({ url });                     // neither API: tell the player what to do
  bare.click(bare.els.copylink);
  assert.match(bare.els.copymsg.textContent, /Copy the page URL/);
  bare.runTimers();
  assert.strictEqual(bare.els.copymsg.textContent, "", "the status line clears itself");
});

test("keyboard: Enter and Space mark the focused square; other keys do nothing", async () => {
  const p = await openPage();
  const cell = p.cells()[3];
  assert.strictEqual(p.press(cell, "Enter"), true, "default action is suppressed (no page scroll on Space)");
  assert.ok(cell.classList.contains("marked"));
  assert.strictEqual(cell.getAttribute("aria-pressed"), "true");
  p.press(cell, " ");
  assert.ok(!cell.classList.contains("marked"));
  assert.strictEqual(cell.getAttribute("aria-pressed"), "false");
  p.press(cell, "Enter");
  assert.strictEqual(p.press(cell, "Enter", true), true, "a held key is swallowed");
  p.press(cell, " ", true); p.press(cell, " ", true);
  assert.ok(cell.classList.contains("marked"), "key repeat does not flicker the mark");
  p.press(cell, "Enter");
  assert.strictEqual(p.press(cell, "a"), false);
  assert.strictEqual(p.press(cell, "Tab"), false);
  assert.strictEqual(p.marked(), 0);
});

test("declining a confirm keeps the card and its marks; no marks means no prompt; print prints", async () => {
  let answer = false;
  const p = await openPage({ confirm: () => answer });
  const card = p.els.cardno.textContent;
  p.click(p.els.new);                                       // nothing marked: nothing to lose, no prompt
  assert.strictEqual(p.confirms.length, 0);
  assert.notStrictEqual(p.els.cardno.textContent, card);

  const kept = p.els.cardno.textContent;
  p.click(p.cells()[1]); p.click(p.cells()[9]);
  p.click(p.els.new);
  assert.strictEqual(p.confirms.length, 1);
  assert.strictEqual(p.els.cardno.textContent, kept, "Cancel keeps the card");
  assert.strictEqual(p.marked(), 2);
  p.click(p.els.clear);
  assert.strictEqual(p.confirms.length, 2);
  assert.strictEqual(p.marked(), 2, "Cancel keeps the marks");

  answer = true;
  p.click(p.els.clear);
  assert.strictEqual(p.marked(), 0);
  p.click(p.els.print);
  assert.strictEqual(p.printed, 1);
});

test("saved marks are capped: the oldest card's marks are deleted from storage, legacy keys adopted", async () => {
  const store = { "pmb_marks_1_4_legacy": "1000000000000000" };   // saved before the index existed
  const p = await openPage({ storage: store });
  assert.deepStrictEqual(JSON.parse(store.pmb_marks_index), ["pmb_marks_1_4_legacy"], "legacy key is tracked on load");
  const keys = () => Object.keys(store).filter((k) => k.startsWith("pmb_marks_") && k !== "pmb_marks_index");
  let firstKey = null;
  for (let i = 0; i < 25; i++) {                            // 25 marked cards against a cap of 24 (+1 legacy)
    p.click(p.cells()[0]);
    if (i === 0) firstKey = keys().find((k) => !k.endsWith("legacy"));
    p.click(p.els.new);
  }
  assert.strictEqual(keys().length, 24);
  assert.ok(!("pmb_marks_1_4_legacy" in store), "the legacy key was oldest, so it went first");
  assert.ok(!(firstKey in store), "then the first card played");
  assert.deepStrictEqual(JSON.parse(store.pmb_marks_index).sort(), keys().sort(), "index and storage agree");
});

test("the same card in another tab: its marks are adopted instead of overwritten", async () => {
  const p = await openPage({ url: "?seed=5&size=4" });
  p.click(p.cells()[0]);
  const key = Object.keys(p.store).find((k) => k.startsWith("pmb_marks_5_4_"));
  p.fire("storage", { key, newValue: "1111000000000000" });  // the other tab completed the top row
  assert.strictEqual(p.marked(), 4);
  assert.ok(p.body.classList.contains("won"));
  assert.ok(!p.body.classList.contains("celebrate"), "a win made elsewhere is shown, not celebrated here");
  p.fire("storage", { key: "pmb_marks_6_4_other", newValue: "0000000000000000" });   // a different card: ignored
  assert.strictEqual(p.marked(), 4);
  p.fire("storage", { key, newValue: null });               // cleared in the other tab
  assert.strictEqual(p.marked(), 0);
});

test("Back to a card that can't be built keeps the current card and puts the address back", async () => {
  const twenty = Array.from({ length: 20 }, (_, i) => "Square " + i + " | 3").join("\n");
  const p = await openPage({ url: "?seed=9&size=4", fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve(twenty) }) });
  const href = p.loc.href;
  await p.popTo("?seed=9&size=5");
  assert.strictEqual(p.cells().length, 16);
  assert.strictEqual(p.loc.href, href, "address and card agree again, so Share sends what is on screen");
});

test("blocked storage warns once that marks can't be saved; missing bingo.js shows a clear error", async () => {
  const p = await openPage({ storageFull: true });
  assert.strictEqual(p.cells().length, 16, "the game still works without storage");
  p.click(p.cells()[0]);
  assert.match(p.els.copymsg.textContent, /can’t be saved/);
  p.els.copymsg.textContent = "";
  p.click(p.cells()[1]);
  assert.strictEqual(p.els.copymsg.textContent, "", "only warned once");

  const broken = await openPage({ bingo: false });
  assert.match(broken.els.grid.children[0].textContent, /Couldn't load the game code/);
  assert.strictEqual(broken.fetches, 0);
  assert.strictEqual(broken.els.new.disabled, true);
});
