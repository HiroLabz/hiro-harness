<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Autopilot-stack

Run Autopilot-full, with one change: a PR that builds on another is based on that PR's branch. Because `{{PR}}` only targets `{{BASE}}`, keep the dependent branch local and open its PR after the lower one merges. Any restack needs a fresh verify and verdict.

**Reply:** each branch with its verdict and what it waits for.
