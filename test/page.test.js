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
    confirm: () => true,
    print() { win.printed = (win.printed || 0) + 1; },
    addEventListener(type, fn) { (win.listeners[type] = win.listeners[type] || []).push(fn); },
  };
  if (opts.bingo !== false) win.Bingo = Bingo;
  const page = {
    els, body, store, loc, win, logged,
    fetches: 0,
    cells: () => els.grid.children.filter((c) => c.classList.contains("cell")),
    click(el) {
      if (el.disabled) return;   // a disabled button swallows the click, as in a browser
      for (let n = el; n; n = n.parent) (n.listeners.click || []).forEach((fn) => fn({ target: el, preventDefault() {} }));
    },
    runTimers() { const due = [...timers.values()]; timers.clear(); due.forEach((fn) => fn()); },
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
      pushState(_s, _t, url) { loc.href = new URL(url, loc.href).href; page.pushes = (page.pushes || 0) + 1; },
      replaceState(_s, _t, url) { loc.href = new URL(url, loc.href).href; },
    },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { if (opts.storageFull) throw new Error("QuotaExceededError"); store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
      key: (i) => Object.keys(store)[i] || null,
      get length() { return Object.keys(store).length; },
    },
    navigator: {},
    fetch: (...args) => {
      page.fetches++;
      return opts.fetch ? opts.fetch(...args) : Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(SQUARES_TXT) });
    },
    setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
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
  assert.strictEqual(p.store.pmb_last, seed + "_4");
  assert.strictEqual(p.els.cardno.textContent, "Card #" + seed);
  assert.strictEqual(p.store.pmb_squares, SQUARES_TXT, "the good list is cached for offline reloads");
  assert.deepStrictEqual(p.logged, []);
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

test("a shared link does not replace the resume card until a square is marked", async () => {
  const store = { pmb_last: "77_4" };
  const p = await openPage({ url: "?seed=12345&size=5", storage: store });
  assert.strictEqual(p.cells().length, 25);
  assert.strictEqual(p.els.rowword.textContent, "Five");
  assert.strictEqual(store.pmb_last, "77_4", "just looking at a friend's card keeps your own");
  p.click(p.cells()[7]);
  assert.strictEqual(store.pmb_last, "12345_5", "playing it makes it yours");

  const bare = await openPage({ storage: { pmb_last: "77_5" } });   // bare revisit resumes seed and size
  assert.strictEqual(bare.cells().length, 25);
  assert.strictEqual(Bingo.readSeed(bare.loc.search, ""), 77);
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
  assert.strictEqual(p.store.pmb_last, seed + "_4");

  p.click(p.els.size5);
  assert.strictEqual(p.cells().length, 25);
  assert.strictEqual(Bingo.readSeed(p.loc.search, ""), seed);
  assert.strictEqual(p.store.pmb_last, seed + "_5");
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
  const href = p.loc.href, last = p.store.pmb_last;
  p.click(p.els.size5);
  assert.strictEqual(p.cells().length, 16, "the card on screen is untouched");
  assert.ok(!p.els.grid.classList.contains("is-error"));
  assert.match(p.els.copymsg.textContent, /Need at least 25 squares/);
  assert.strictEqual(pressed(p.els.size4), "true");
  assert.strictEqual(p.loc.href, href);
  assert.strictEqual(p.store.pmb_last, last);
  assert.strictEqual(p.els.new.disabled, false);
});

test("an old #seed link opens that card and the stale hash is dropped from the URL", async () => {
  const p = await openPage({ url: "#7" });
  assert.strictEqual(p.els.cardno.textContent, "Card #7");
  assert.strictEqual(p.loc.hash, "");
  assert.strictEqual(Bingo.readSeed(p.loc.search, ""), 7);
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
