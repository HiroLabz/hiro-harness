<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

### Shipping

**You own the readiness of each PR. A person merges.**

1. Each PR has its own verdict from an agent that did not write it. Green CI and a bot review are not verdicts: neither runs the change as a user would.
2. Order PRs by dependency. Ready means the contiguous run from the bottom with PASS or PASS+NOTES. A verified PR above an unverified one waits.
3. Re-check that each verdict describes the code. The harness ties a verdict to the exact tree: after a rebase or a code change, verify and get a verdict again, then `{{PR}} --update <number>`.
4. Report each PR: head SHA, verdict, CI, the order to merge in. Stop there. Never merge, enable auto-merge, change protection settings or use `--admin`.
5. After a person merges, confirm with `gh pr view <pr> --json state,mergedAt,baseRefName` and that the commit is in the base. A queued merge is not a merge.

**Reply:** the ready run, each verdict, what is blocked and why.
