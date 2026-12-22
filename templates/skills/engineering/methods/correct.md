<!-- hiro-harness's own, beside the pstack files. ../SKILL.md's house rules win. -->

# Correct the mistakes that repeat

AGENTS.md says it: the same mistake twice means a check, not a reminder. This method does
that work. It is **principle-encode-lessons-in-structure**, with proof. Assume the next contributor is an agent that sees only the files it opened,
copies the nearest example and takes the shortest path that compiles. Change the repository
so that path is the right one.

## 1. Collect the evidence

A mistake counts once it has happened twice. Gather the repeats from what the repository
already records, and cite each one:

- `{{EXEC}} hiro-harness report --days 90`: what the hooks and gates refused, repeats first;
  the reverts and fix-ups in git; the files fixed more than once; and the rules nothing but a
  reviewer enforces (rows of the rules table with no enforcer, lines tagged `[review]` in
  `docs/agents/standards/`). `--json` gives all of it to a script. Read the diffs behind the
  reverts, fix-ups and often-fixed files: two fixes to one file are often one class.
- Review comments on recent pull requests: `gh pr list --state merged --limit 30`, then
  `gh api repos/{owner}/{repo}/pulls/<n>/comments` for the ones with discussion.
- The rules a person already wrote down for agents: AGENTS.md outside the managed block,
  `docs/`, comments that explain a workaround.

Group them into classes: one class is one wrong move, whatever file it happened in. Drop
one-offs. For each class keep two or three real examples (a commit, a refusal line, a review
comment) — you will need one to prove the fix.

## 2. Fix each class at the highest level that holds

Try the levels in order and stop at the first that works. Say why each higher one didn't.

1. **Architecture removes it.** Give each piece of state one owner and each task one way.
   Hide internals so the wrong import fails. Replace two lists kept in step by hand with one
   source. Delete the old way, so there is nothing wrong to copy.
2. **A type makes it unwritable.** A union instead of flags, a branded id, a parse at the
   boundary. The compiler refuses the bad state.
3. **A lint, a hook or a verify step refuses it, and its message names the fix.** "Use
   `api()` from `src/lib/api/client.ts`", not "invalid import". When the pattern is already
   common, fail only on lines a change adds, so the rule can land today.
4. **A test pins the behaviour.** Only when the mistake is a behaviour, and only a test that
   fails when that behaviour breaks.
5. **A sentence in AGENTS.md**, only for a judgment call no tool can check. Nothing fails
   when an agent skips it, so it is the last resort. Write it as what to look for in the diff, the test
   the change must carry, and the issue where the mistake happened, so a reviewer can apply
   it and a later reader knows why it exists.

## 3. Prove each new check

A check that never fired proves nothing. For each one:

- Re-create one of the real past mistakes on a scratch branch (check out the bad commit's
  file, or replay the refused command) and run the check: it must fail, and its message must
  name the fix. Quote that output.
- Run it on the current tree: it must pass, or list only what the change already fixes.
- Make sure the same command runs locally and in CI: a step in `harness.config.json`, the
  lint config, or a hook. A check only CI runs is found too late; one only a laptop runs is
  skipped.

An exception goes on the offending line with its reason, never as a rule switched off for a
whole file.

## 4. Keep the rules table

The project keeps one table that pairs each rule with what enforces it. Use the one that
exists (a standards doc whose rules carry tags like `[tsc]`, `[lint]`, `[review]`), or add a
"## Rules and what enforces them" section to AGENTS.md, outside the managed block:

| Rule | Enforced by |
|---|---|
| Server code calls the API through `api()` | lint: `noRestrictedImports` in `biome.jsonc` |

Add a row for every class you fixed. When a rule is in the table with nothing enforcing it
and the mistake happened again, that is a repeat: fix it at a higher level now. Remove a row
once its mistake can no longer be made. `report` lists the rows with no enforcer and the
`[review]` rules each time it runs: retag a `[review]` rule (`[lint]`, `[tsc]`, `[test]`)
in the same commit as the check that now enforces it.

## 5. Ship

One commit per class, each with the check and the code it fixes, so a revert is clean.
`{{VERIFY}}` exits 0, and the pull request lists each class with its evidence, the level you
chose and why a higher one didn't work, and the quoted output of the check failing on the
past mistake.
