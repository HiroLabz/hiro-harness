<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Authoring a skill

1. State when the skill should trigger and what a session does differently with it.
2. Write a short SKILL.md: frontmatter `name` and `description`, then steps. Put detail in files read on demand.
3. A project's own skill never edits a file marked `hiro-harness:managed`.
4. Try it on a real task with a fresh agent (the Eval playbook) and fix what it got wrong.
