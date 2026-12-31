# Perry Mason Bingo

A single-page, play-along bingo game for watching *Perry Mason* episodes. Start an
episode, then tap a square whenever it happens on screen. Four or five in a row — across,
down, or corner to corner — wins.

Live at **https://perrymason.gamesmarts.net**.

## What it does

- **Choose your board.** Play **4×4** (four in a row, the default) or **5×5** (five in a row);
  the 4×4 game finishes faster, a better fit for one episode. The toggle sits next to the controls.
- **Weighted, varied cards.** Each card draws from a pool of squares (16 for 4×4, 25 for
  5×5). Squares carry a 1–5 weight — common events (weight 5) land on most cards, rare ones
  (weight 1) are occasional — so cards vary and stay winnable. Mutually-exclusive squares
  can share a group (e.g. the four murder-method squares) so at most one lands on a card.
- **Play on screen.** Tap squares to mark them; the page detects a win (any row, column, or
  diagonal), flashes a "Bingo!" banner over the card for a moment, and then leaves the card
  outlined so you can keep playing. Your marks are saved in your browser, so reloading
  mid-episode keeps your progress.
- **Fresh each visit; reloads keep the card.** A card's address carries its seed and size, so
  reloading the page — or reopening a card's `?seed=` link — brings back that exact card with
  your marks intact (same browser). But visiting the bare site address always deals a fresh 4×4
  card: the game does not resume your last card from a plain visit, so you start clean each time.
  Note the effect of a `squares.txt` edit: a card is dealt from its seed and the current list, so
  after a list change the same card number has different squares and the old marks can't be shown
  on it. If you had marked squares on such a card, the page says so when you next open its link,
  rather than showing a blank card without comment. (The old marks stay saved while they are among
  your 24 most recent cards, and come back if the list is restored in that time.) "New card" and a
  bare visit both start fresh; a shared `?seed=` link always opens that specific card.
- **Print option.** "Print this card" renders the current card clean, in black-and-white,
  including its seed and size so a paper card can be reproduced.
- **Shareable cards.** Every card is defined by a seed and size in the URL
  (`?seed=NNN&size=N`). Use "Share / save card" and send it — the recipient gets the
  identical board (the link carries the card, not your marks).
- **No backend, no accounts, no cookies.** The game runs entirely in the browser. What it stores
  stays in this browser's local storage: your marks
  for up to 24 recent cards, which changed-card notices you have already seen, and a copy of the squares list so the card still loads on a flaky connection (not a full
  offline mode: the page itself still has to come from the network or the browser's cache). The page loads a self-hosted, cookie-less
  [GoatCounter](https://www.goatcounter.com/) script that keeps an anonymous count of page
  views (all cards are counted as one page), and web fonts from Google Fonts.

## Files

- `index.html` — the page: HTML, CSS, and the UI script.
- `bingo.js` — the pure game logic (seeded PRNG, weighted draw, squares parser, win check,
  which card to open on load, saved-marks bookkeeping), shared by the page and the tests.
- `squares.txt` — the square list (see below). Required at runtime; fetched on load.
- `test/bingo.test.js` — unit tests for `bingo.js` and the lint (`node --test`).
- `test/page.test.js` — smoke tests that run the page's inline script against a small DOM stub
  (card deals, win overlay, shared links, offline fallback, error states).
- `scripts/lint-squares.js` — fails if `squares.txt` can't make a 5×5 card, has bad lines or a
  one-member group, or has a square or word too long for a cell.
- `.github/workflows/ci.yml` — runs the tests and the lint on push / PR, then deploys `main`.
- `scripts/check.sh` — the one gate: the tests and the lint, with a skipped test counted as a failure.
  CI's test job and the pre-push hook both run it; add a new check there, not to one caller.
- `.githooks/pre-push` — optional local gate that runs `scripts/check.sh` before a push.

## Editing the squares

Squares live in `squares.txt`, one per line:

```
<text> | <weight 1-5> | <group>
```

- The weight and group are optional. No weight defaults to 3.
- `weight` 5 = happens almost every episode (easy mark); 1 = rare.
- `group` (optional third field) marks mutually-exclusive squares; at most one square per
  group lands on a card. Within a group the weights mainly set which member appears: each member
  competes with its group mates, so it lands less often than an ungrouped square of the same weight.
- Blank lines and lines starting with `#` are ignored — so a square can't begin with `#`.
- Keep at least 25 real squares (a 5×5 card needs 25), counting each group once since a group
  puts at most one square on a card. The more squares, the more cards vary.
- A group needs two or more members; a one-member group is treated as a typo.
- Keep each square to 42 characters or fewer, and each single word to 13 or fewer (hyphenate
  longer ones). These limits keep the grid tidy; they do not guarantee a word stays on one line.
  Words of 11 to 13 characters were measured breaking across two lines on phones (usually at a
  hyphen; a cell grows rather than cutting text off). Shorter words read best.
- No duplicate squares. Two lines count as the same square when their text matches ignoring case,
  runs of whitespace, and curly-vs-straight quotes; the repeated line is dropped.
- A weight, if given, must be a whole number from 1 to 5. The page quietly falls back to 3 for a
  bad weight (`6`, `2.5`, …), but the lint refuses it and fails the build.
- Group names are compared ignoring case (`Murder` and `murder` are one group), and a line may
  have at most three `|`-separated fields (text, weight, group) — a fourth is rejected.

The lint (`node scripts/lint-squares.js`) enforces these rules and blocks the deploy.

Adding a square is a one-line edit — no code changes. Note that editing the list or any weight
changes which card a given `?seed=` produces, so previously shared links won't reproduce their
old cards.

## Develop / test

```sh
python3 -m http.server 8000 --bind 127.0.0.1   # serve to this machine only; open http://localhost:8000
scripts/check.sh               # THE GATE: tests + content lint, nothing skipped (what CI and the hook run)
node --test                    # just the tests
node scripts/lint-squares.js   # just the content lint
```

`--bind 127.0.0.1` keeps the dev server off the local network: without it `http.server` binds
every interface and serves the whole working directory — including `.git/` and untracked files —
to anyone on the same Wi-Fi. The tests need **Node 18 or newer** (for the built-in `node --test`
runner); CI runs on the current LTS (`lts/*`).

CI runs on pull requests and on pushes to `main`, and can be started by hand (see Deploy). A branch with no PR gets no CI run. To catch a bad `squares.txt` edit before
it leaves your machine, enable the bundled pre-push hook once per clone:

```sh
git config core.hooksPath .githooks
```

## Deploy

Static page — serve `index.html`, `bingo.js` and `squares.txt` from any web host / CDN. No
build step. Deployment is via GitHub Pages, gated behind the test job in
`.github/workflows/ci.yml`: on a push to `main` the tests and lint run first, and only on
green does the deploy job publish those four files. This relies on **Settings → Pages →
Source** being **GitHub Actions** (it is); if Pages is ever reset to "deploy from a branch",
set it back. Setting it back does not start a run, so nothing is published until the next push to
`main` — to re-publish straight away, start the workflow by hand on `main` (**Actions → CI & Deploy →
Run workflow**, or `gh workflow run ci.yml --ref main`). A manual run still runs the tests and lint
first, and deploys only from `main`.

The custom domain (`perrymason.gamesmarts.net`) lives in **Settings → Pages**, not in the repo's
`CNAME` file: under the GitHub Actions deploy, an existing `CNAME` file is ignored and is not
required. The deploy still copies `CNAME` into the published artifact, so it is served as a plain
file at `/CNAME`, but editing it does not move the domain — change the domain in Pages settings.
On any other host the file means nothing.

The game logic lives in `bingo.js`, loaded with a `?v=` cache-buster in `index.html` so a
visitor can't run a cached, stale `bingo.js` (an old parser or draw) against a freshly deployed
`squares.txt`. The deploy job stamps `?v=` with the commit SHA on every publish, so there is
nothing to bump by hand; the `?v=dev` in the repo is only what a local server sees. If you host
the files some other way, replace `dev` with something that changes on each release.

Hosting a copy somewhere else? Two things in `index.html` point at this site and should be changed
or removed first: the `<link rel="canonical">` / `og:url` address in the head, and the GoatCounter
`<script>` at the bottom (otherwise your page views are counted on this site's stats server).
`squares.txt` itself is always fetched `cache: no-cache`.

## A note on copyright

This is a non-commercial fan tribute. It is not affiliated with, endorsed by, or connected
to the owners of *Perry Mason*; character names belong to their respective rights holders.
Kept free and unbranded on purpose.
