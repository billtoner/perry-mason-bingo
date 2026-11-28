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
  assert.match(testJob, /run: bash scripts\/check\.sh/);
  assert.doesNotMatch(testJob, /run: node /, "CI's test job must not keep its own list");
  assert.match(ci, /deploy:\n\s+needs: test/, "the deploy must still wait for the gate");
  const hook = fs.readFileSync(path.join(REPO, ".githooks", "pre-push"), "utf8");
  assert.match(hook, /exec bash scripts\/check\.sh/);
  assert.doesNotMatch(hook, /^node /m, "the hook must not keep its own list");
});
