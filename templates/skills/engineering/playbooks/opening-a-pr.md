<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Opening a PR

Every playbook that changes code ends here.

1. Work on the issue's branch in its own worktree. Small, ordered commits. Run the **deslop** method over the diff.
2. Run `/code-review`, or **interrogate** when the design is contested. Act on what it finds.
3. `{{VERIFY_CHANGED}}` exits 0 on the committed tree. Push.
4. Run the **independent verification** in `../SKILL.md`. A FAIL goes back to the code, then step 3.
5. Fill in `.github/pull_request_template.md` and open the PR with `{{PR}}`. Never `gh pr create`.

Opening a PR never merges it. Merging is a person's.
