<!-- hiro-harness's own, merged with pstack's version (MIT, see ../NOTICE.md). ../SKILL.md's house rules win. -->

# Keep the feature map honest

The feature map under `.claude/skills/verify-app/features/` says, for each thing a user can
do, how to reach it, how to drive it and what proves it worked. It goes stale the moment the
app changes, and a stale recipe teaches the next agent the wrong steps. This method is the
upkeep: every feature read from the source, every feature driven live.

## What you may change

Only the verify-app skill's own project files: `app.md`, `features/`, and helper scripts
they name. Never product code. When the app no longer does what a recipe says, decide which
it is:

- **Drift:** the recipe is wrong and the app is right. Fix the recipe.
- **A harness gap:** the app works, but the recipe can't drive it (a handle changed, a seed
  is missing). Fix the recipe or its helper.
- **A product bug:** the app is wrong. Don't edit the recipe to match it. Report it, with
  the steps and what you saw, as a ClickUp task.

## 1. The index

`{{VERIFY}}` already refuses a map whose index misses a recipe or links a missing one, a
recipe without "How to get to it", "Driving it" or "What proves it worked", and a recipe that
names a file (in backticks) that no longer exists. Start there: fix what it reports. Then
read `features/README.md` for what no check sees: two recipes for one feature, an entry whose
description no longer matches its recipe.

Each recipe names its spec and its source in backticks (`e2e/sign-in.spec.ts`,
`src/app/sign-in/page.tsx`), so verify notices when one moves, and notes a recipe whose files
a branch changed.

## 2. From the source

For each feature file, read the code it describes: the route or screen, the handler, what it
saves. Note every claim the recipe makes that the code no longer supports, with a `file:line`.
Many features: give each one to a read-only subagent that returns the feature's summary, its
entry points, the drift it found (or "none"), and one recipe to drive it. Subagents never
drive the app and never edit files. Spot-check the drift they cite, and merge recipes that
need the same app state into one drive.

Then look for user-facing features with no recipe: routes, screens and commands added since
the map was last touched (`git log --since=<the map's last commit date> --stat`). Name the
source path before you call one missing.

## 3. Live

Required even when the source looked clean. Start the app as `app.md` says and run its
Doctor check. Drive every feature at least once, one at a time, against that one instance:

- Run the Doctor check again after any drive that failed or surprised you. Never drive an
  instance in a state you haven't checked.
- A feature you can't reach is `unreachable` only with the reason (a role, a third party, a
  device) and the route you tried. If the recipe doesn't name that prerequisite, that is
  drift.
- Never weaken a recipe's end state to make it pass. A journey that fails is a finding.
- A drive that fails for a reason outside the feature (the seed was used up by an earlier
  run, a rate limit, a stopped worker) is not drift and not a bug: reset to the state the
  recipe's "Gotchas" names, then drive it again. If the recipe didn't name that state, add it.
- Keep the evidence (screenshots, output) where `app.md` says, and check it is still there
  after the cleanup.

## 4. Ship or stop

Say which outcome it was:

- **Clean:** every feature read and driven, nothing to change. No branch, no PR.
- **Changed:** one pull request with the proven recipe fixes. Each fix was driven live after
  it was made.
- **Blocked:** say exactly what stopped the pass and which features it didn't reach.

Report the features covered, the drift fixed, the product bugs filed, and anything
unreachable with its reason. Remove the "Draft" line from each recipe you drove end to end.
