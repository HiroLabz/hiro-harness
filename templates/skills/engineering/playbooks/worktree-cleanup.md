<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Worktree cleanup

1. Audit: `git worktree list --porcelain`, then for each path its size, `git -C <path> status --porcelain --untracked-files=all --ignored=matching`, `git -C <path> log -1`, whether its commits are on a remote, and its PR state.
2. Show the list: merged and clean, in use, uncommitted, untracked, ignored files such as `.env`, unpushed commits, locked.
3. Other sessions use worktrees too. Remove only the paths the person names, after they read the list.
4. `git worktree remove <path>`, without `--force`, then `git worktree prune`. If it refuses, report why.

**Reply:** what was removed, what was kept and why.
