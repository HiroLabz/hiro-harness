<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Autopilot-full

**Several independent PRs, one owner each. Nothing merges: a person clicks every merge.**

1. State the queue, the number of owners and verifiers, and wait for the person's go.
2. One owner per PR, in its own worktree and branch off the base, each from its own ClickUp task. The owner builds, verifies and pushes.
3. Run owners in parallel, never stacked.
4. Each code-ready head gets an independent verification. Block only for a failing run at the head, a failed gate or a wrong doc. Everything else is a follow-up.
5. Two fix rounds per PR is the ceiling. Then report it blocked with the evidence.
6. Anything that loosens a gate goes to a person. No agent approves it.
7. Stop at once when the person says stop.

**Reply:** each PR's state, verdict and link, and what waits on a person.
