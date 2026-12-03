<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Pause safely

1. Stop at a safe boundary. Finish or back out the current step and stop your subagents.
2. Push nothing new. Open no PR.
3. If the tree passes the commit hook, commit on the issue's branch. Otherwise leave it uncommitted and say so. Never skip the hook.
4. Write a resume note in a git-ignored place: intent, what is verified, state, next steps, key files, gotchas. Give its path.

**Reply:** what is on disk, commits made, whether the tree is clean, the first action on resume.
