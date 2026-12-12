# /land — perry-mason-bingo

This repo has **no staging**: `main` is production. The CI workflow
(`.github/workflows/ci.yml`) runs on every push to `main`, and on a passing gate its deploy job
publishes the site to **perrymason.gamesmarts.net**. Therefore **landing here is deploying.**

Follow these steps; they override the general `/land` procedure.

1. **Commit first.** Run `git status`.
   - Clean → go on.
   - Dirty, and the user gave a message or asked you to commit → commit with their message, or a
     concise Conventional-Commits message describing the actual change. End it with the session's
     required attribution line, if any.
   - Dirty, and no commit was asked for → stop and list what is uncommitted. Landing integrates
     commits, never loose edits.

2. **Confirm the deploy before pushing.** A push to `main` publishes to the live site. Say so and
   get the user's explicit go-ahead, **unless** their message already made clear they want it live
   (e.g. "land and deploy", "push it live"). Committing locally (step 1) is safe and needs no
   confirmation; the live push does.

3. **Push, fast-forward only.**
   1. `git fetch origin`.
   2. On `main`: `git rebase origin/main` (stop on a conflict), then `git push origin main`.
      On a feature branch: `git rebase origin/main`, then `git push origin <branch>:main`.
   3. Never force-push; never rewrite `main`. If the push is rejected because `main` moved, fetch,
      rebase, and try once more; if rejected again, stop and report.
   4. Confirm `origin/main` now points at the landed commit.

4. **If the push is refused,** the pre-push hook is doing its job. Report the failure verbatim and
   stop; fix it, then land again. If it reports no review on record, run `/check`, then land again.
   Never bypass (`--no-verify`, `SKIP_PREPUSH`, `ALLOW_UNREVIEWED`, `SKIP_TESTS`) on your own — those
   are the owner's call.

5. **Close cited queue items** after the push succeeds:
   `/usr/bin/python3 ~/bin/land_close.py --app perry-mason-bingo --range origin/main..HEAD`
   (no-op when nothing is cited).

6. **Report** the landed commit, confirm `origin/main`, and name the CI & Deploy run that the push
   started so the user can watch it to the live site.
