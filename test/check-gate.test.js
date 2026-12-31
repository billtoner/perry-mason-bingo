// scripts/check.sh is the one gate: CI's test job and the pre-push hook both run it, and it does
// not skip. It is driven here through CHECK_NODE pointing at a stand-in, so these tests never
// re-enter the real suite. Child processes get an environment without GIT_* (this suite runs
// inside the pre-push hook, where git exports GIT_DIR) and without the caller's CHECK_* settings.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO = path.join(__dirname, "..");
const CHECK = path.join(REPO, "scripts", "check.sh");
const OK = "# tests 55\\n# pass 55\\n# fail 0\\n# skipped 0";

function gate({ said = OK, testRc = 0, lintRc = 0, args = [], env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
  const log = path.join(dir, "calls.log");
  const node = path.join(dir, "node");
  fs.writeFileSync(node,
    `#!/bin/sh\necho "node $* GIT_DIR=\${GIT_DIR:-unset}" >> "${log}"\n` +
    `case "$1" in\n  --test) printf "${said}\\n"; exit ${testRc} ;;\n  *) exit ${lintRc} ;;\nesac\n`);
  fs.chmodSync(node, 0o755);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|CHECK_)/.test(k)));
  const run = spawnSync("bash", [CHECK, ...args], { cwd: dir, encoding: "utf8", env: { ...clean, CHECK_NODE: node, ...env } });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  return { rc: run.status, out: run.stdout, err: run.stderr, calls };
}

test("the gate runs the tests, then the lint", () => {
  const r = gate();
  assert.strictEqual(r.rc, 0, r.out + r.err);
  assert.deepStrictEqual(r.calls.map((c) => c.replace(/ GIT_DIR=.*/, "")), ["node --test", "node scripts/lint-squares.js"]);
  assert.match(r.out, /check\(bingo\): passed/);
});

test("a failing test run or a failing lint fails the gate, and the other still runs", () => {
  for (const kw of [{ testRc: 1 }, { lintRc: 1 }]) {
    const r = gate(kw);
    assert.strictEqual(r.rc, 1, JSON.stringify(kw) + r.out);
    assert.strictEqual(r.calls.length, 2);
    assert.match(r.out, /check\(bingo\): FAILED/);
  }
});

test("a skipped test is a failure, in either reporter format", () => {
  for (const said of ["# tests 55\\n# pass 53\\n# fail 0\\n# skipped 2", "ℹ tests 55\\nℹ pass 53\\nℹ fail 0\\nℹ skipped 2"]) {
    const r = gate({ said });
    assert.strictEqual(r.rc, 1, said + r.out + r.err);
    assert.match(r.err, /SKIPPED/);
  }
});

test("a run in which nothing passed is a failure, not a pass", () => {
  const r = gate({ said: "# tests 0\\n# pass 0\\n# fail 0\\n# skipped 0" });
  assert.strictEqual(r.rc, 1, r.out + r.err);
  assert.match(r.err, /proved nothing/);
});

test("the checks do not inherit git's hook variables", () => {
  const r = gate({ env: { GIT_DIR: "/nonexistent/.git" } });
  assert.strictEqual(r.rc, 0, r.out + r.err);
  assert.ok(r.calls.every((c) => c.endsWith("GIT_DIR=unset")), r.calls.join("; "));
});

test("unknown arguments are refused and a missing node is 'cannot run'", () => {
  const r = gate({ args: ["--fast"] });
  assert.strictEqual(r.rc, 2);
  assert.deepStrictEqual(r.calls, []);
  const src = fs.readFileSync(CHECK, "utf8");
  assert.match(src, /CANNOT RUN — node is not installed[\s\S]{0,120}exit 3/);
});

test("both callers run the gate and keep no check of their own", () => {
  const ci = fs.readFileSync(path.join(REPO, ".github", "workflows", "ci.yml"), "utf8");
  const testJob = ci.slice(ci.indexOf("\n  test:"), ci.indexOf("\n  deploy:"));
  // Whole-line match: a prefix match would miss `... check.sh || true`, which greens the job
  // whatever the gate says.
  assert.match(testJob, /^\s+run: bash scripts\/check\.sh$/m);
  assert.doesNotMatch(testJob, /run: node /, "CI's test job must not keep its own list");
  assert.doesNotMatch(testJob, /continue-on-error/, "the gate step must not be allowed to fail softly");
  assert.match(ci, /deploy:\n\s+needs: test/, "the deploy must still wait for the gate");
  assert.doesNotMatch(ci, /always\(\)/, "the deploy must not run after a failed gate (always())");
  const hook = fs.readFileSync(path.join(REPO, ".githooks", "pre-push"), "utf8");
  // Whole-line again: `exec bash scripts/check.sh --help` would pass the hook on every push.
  assert.match(hook, /^exec bash scripts\/check\.sh$/m);
  assert.doesNotMatch(hook, /^node /m, "the hook must not keep its own list");
});

test("a spec-format pass summary is accepted, not only the TAP format", () => {
  // The stand-in's default OK output is TAP (`# pass N`); node 26 and CI print the spec format
  // (`ℹ pass N`). Feed the spec format so the pass pattern's `ℹ ` branch stays pinned.
  const r = gate({ said: "ℹ tests 55\\nℹ pass 55\\nℹ fail 0\\nℹ skipped 0" });
  assert.strictEqual(r.rc, 0, r.out + r.err);
  assert.match(r.out, /check\(bingo\): passed/);
});

// --- Fixture tests against the REAL node, so the skip/colour handling is exercised end to end ---
const REAL_NODE = process.execPath;
function gateReal({ files, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-real-"));
  const tdir = path.join(dir, "t");
  fs.mkdirSync(tdir);
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(tdir, name), body);
  // CHECK_NODE stand-in: for `--test`, run the REAL node against the fixture dir (not the repo
  // suite); the lint call is a trivial success, since these tests are about the test step only.
  const node = path.join(dir, "node");
  fs.writeFileSync(node, `#!/bin/sh\nif [ "$1" = "--test" ]; then exec "${REAL_NODE}" --test "${tdir}"; fi\nexit 0\n`);
  fs.chmodSync(node, 0o755);
  // Strip NODE_TEST_* too: this helper runs a real `node --test` nested inside the outer test
  // runner, and an inherited NODE_TEST_CONTEXT makes node refuse to run files ("recursively within
  // a test file"), which would make the gate fail for the wrong reason.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|CHECK_|FORCE_COLOR|NO_COLOR|NODE_TEST)/.test(k)));
  const run = spawnSync("bash", [CHECK], { cwd: dir, encoding: "utf8", env: { ...clean, CHECK_NODE: node, ...env } });
  return { rc: run.status, out: run.stdout, err: run.stderr };
}

test("a skipped SUITE fails the gate, though node's summary still reads skipped 0", () => {
  const r = gateReal({
    files: {
      "a.test.js": 'const { test, describe } = require("node:test");\n'
        + 'test("real pass", () => {});\n'
        + 'describe.skip("skipped suite", () => { test("inner", () => {}); });\n',
    },
  });
  assert.strictEqual(r.rc, 1, r.out + r.err);
  assert.match(r.err, /SKIPPED/);
});

test("a fully passing run under FORCE_COLOR=1 still passes (colour codes don't hide the summary)", () => {
  const r = gateReal({
    files: { "a.test.js": 'const { test } = require("node:test");\ntest("real pass", () => {});\n' },
    env: { FORCE_COLOR: "1" },
  });
  assert.strictEqual(r.rc, 0, r.out + r.err);
  assert.match(r.out, /check\(bingo\): passed/);
});

test("with no node on PATH the gate cannot run and exits 3 (the branch is executed, not just present)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-nonode-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  // A PATH holding the few tools check.sh needs at startup, but NOT node, so `command -v node`
  // fails and the exit-3 branch actually runs.
  for (const t of ["dirname", "git", "grep", "sed", "cat", "pwd", "printf"]) {
    const p = spawnSync("sh", ["-c", "command -v " + t], { encoding: "utf8" }).stdout.trim();
    if (p) { try { fs.symlinkSync(p, path.join(bin, t)); } catch (e) { /* already linked */ } }
  }
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|CHECK_)/.test(k)));
  const r = spawnSync("/bin/bash", [CHECK], { cwd: dir, encoding: "utf8", env: { ...clean, PATH: bin } });
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /CANNOT RUN/);
});
