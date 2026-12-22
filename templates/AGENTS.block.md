<!-- hiro-harness:start (managed by hiro-harness {{VERSION}}; `hiro-harness init` replaces this block, so put project notes outside it) -->
## How we work

Agents write the code. A person writes the spec and reads the result. A program decides
everything in between: `{{VERIFY}}` exits 0, or the work is not done.

These rules are checked by tools. When one refuses a command, it names the command to run
instead: run that. Never work around a refusal.

### One issue, start to finish

| Step | What you do | What checks it |
|---|---|---|
| 1. Pick up | Work only from a ClickUp task. No issue, no code: ask for one. | {{ISSUE_CHECK}} |
| 2. Check the spec | The issue needs an outcome, acceptance criteria you can check, and what's out of scope. If any is missing or vague, stop and ask for the issue to be fixed. Don't guess. | You |
| 3. Plan | In plan mode, on the issue's own branch and worktree. Say which files change, the test you'll write first, and how you'll show each criterion in the running app. Wait for the plan to be read. A run nobody can answer (`claude -p`, CI, an orchestrator) counts the prompt that started it as the approval: write the plan down first, repeat it under "Decisions and tradeoffs" in the pull request, and carry on. | The person reading it |
| 4. Implement | A failing test first, then the code that passes it. Stay inside the issue's scope. | Types, lint, the guards |
| 5. Verify | `{{VERIFY_CHANGED}}` exits 0, and you have shown each acceptance criterion working in the running app.{{BROWSER_STEP}} | The Stop hook runs it whenever you try to finish; CI runs the full gate |
| 6. PR and close | AI review and the blast radius (`{{EXEC}} hiro-harness blast-radius`: what this could break outside its diff, and the one fact it is safe because of), then a verdict from an agent that did not write the change, then `{{PR}}`. Then link the PR on the ClickUp task, move the task, add a one-line summary. | The `pr` script, then CI |

A red verify always goes back to step 4. Nothing leaves step 5 red.

### Branches

```
{{TYPES_PATTERN}}   one per issue, cut from {{BASE}}, merged back into {{BASE}}
{{PROTECTED}}       protected: changed by pull request only
```

- The name is `<type>/<ISSUE-ID>-<short-slug>`: `{{TYPE_EXAMPLE}}/CU-86abc123-add-login-form`. Lower-case
  words joined by hyphens, after the ClickUp task id.
- One worktree per branch:
  `git worktree add ../<repo>-CU-86abc123 -b {{TYPE_EXAMPLE}}/CU-86abc123-add-login-form origin/{{BASE}}`
- Never commit or push to a protected branch. Promotion from {{BASE}} onwards is the
  release flow's, never part of an issue. When a person asks for one, open it with
  `hiro-harness promote --from <branch> --to <branch>`; they merge it.
- A pull request is small, one logical change, squash-merged, and green before a person
  reviews it.

### Commits

Conventional Commits. The first line is `<type>(<optional scope>): <summary>`:

```
feat(auth): add password reset form

Members who forgot their password had to email support. The form sends
a reset link that expires after an hour.

Refs: CU-86abc123
```

- Types: {{COMMIT_TYPES}}. `feat` adds behaviour a user can see, `fix` corrects it, and the
  rest change neither.
- The summary is an instruction in lower case with no full stop: "add", not "Added" or
  "Adds". The first line is at most {{MAX_HEADER}} characters.
- The body, after a blank line, says why. The diff already says what.
- A breaking change has `!` before the colon and a `BREAKING CHANGE:` line in the body.
- Every commit names its ClickUp task. The commit hook adds `Refs: <ISSUE-ID>` from the
  branch name when you leave it out.
- One logical change per commit. Stage the paths you changed by name.
- The commit hook runs `{{VERIFY_STAGED}}` on what the commit carries: skipped tests, the
  comments rule, and any step with a `staged` command.
- The pull request's title follows the same first-line rule: it becomes the squash commit.
- Never `--no-verify`. If a hook refuses a commit, fix what it reports.

### The gate

Three tiers of one command. Its steps are in `harness.config.json`.

```bash
{{VERIFY_STAGED}}    # at every commit, by the git hook: what the commit carries
{{VERIFY_CHANGED}}   # while working and before the PR: what this branch changed
{{VERIFY}}           # the full gate: every step. CI runs it on every pull request
```

`{{VERIFY_CHANGED}}` skips the slow full-tier steps and the steps whose `paths` match nothing
you changed. A change to a lockfile, a `package.json`, a tsconfig or another trigger file
makes it a full run, and a change only to docs runs no step. CI runs the full gate, and CI
is the authority: red in CI is not done, whatever happened locally.

When the project turns them on in `harness.config.json`, verify also holds the feature map
and the changelog to the branch:

- **Feature recipes** (`featureMap.require`). On a branch with a `feat` or `fix` commit,
  change a file a recipe in `.claude/skills/verify-app/features/` names, and that recipe
  changes too: drive it again, then update its steps or what proves it worked. Files
  matching `featureMap.ignore` (unit tests) don't count. On any branch, a new screen or
  route (`featureMap.screens`) gets a recipe, or a line in the recipe of the feature it
  belongs to.
- **Changelog** (`changelog.file`). A branch with a `feat` or `fix` commit adds a line under
  `## [Unreleased]`, under `### Added` or `### Fixed`, written for the people who use the app
  and ending with the issue id: `- Members in Perth see their own date (CU-86abc123)`.

With `pr.requireTestSteps` on, the pull request of a `feat` or `fix` branch has a
`## Test steps` section: numbered steps a person can follow in the running app, from the
recipes the branch changed.

Test counts are compared with the base branch: a branch may add tests, never lose them.
There is nothing to commit for it. On the lines a branch adds, no `TODO`, `FIXME`, `XXX`
or `HACK` comment and no comment that switches a check off (`istanbul ignore`,
`@ts-ignore`, `eslint-disable`, `# noqa`, `# type: ignore`): unfinished work is an issue,
not a comment.
{{STANDARDS}}

**Never game the checks.** No `.skip`, `.only` or `.todo`, no deleted test, no weakened
assertion, no lowered baseline, budget or threshold, no rule switched off to get past the
gate. If the gate blocks you, it is telling you something about your change. If you believe
the check itself is wrong, stop and report the numbers and the reason: changing it is a
person's decision.

### Tests

A test that can't fail isn't a test. Before you keep one, ask: would it still pass if the
function under test returned `undefined`?

| Weak | Write this |
|---|---|
| `expect(result).toBeDefined()` | The shape: the status, the id, the count |
| `expect(store.put).toHaveBeenCalled()` | The payload it was called with, or the state it left behind |
| An expected value computed by the code under test | A literal value |

Fast checks (types, lint, unit tests) say the code is well formed. Only the running app
says the feature works. For every acceptance criterion, drive the app the way a user
would and confirm what it left behind: the database row, the file, the email.

### Flaky tests

A test that fails and then passes on the same code is a failing test.

- Never add a retry, raise a timeout, or re-run until green to get past it. verify refuses
  retries in the runners, the tests and the scripts.
- Find the cause: a race, a fixture two tests share, a clock, a timeout too tight for a
  loaded machine. Fix that, and show the test failing before the fix when you can.
- If it can't be fixed in this change, open an issue with the test's name, the output and
  what the machine was doing, and say so in the pull request. A skip still needs a person's
  `// harness-allow: <reason>` naming that issue.

Deferred work lives in the issue tracker, never in a TODO or a doc.

{{BROWSER_RULE}}### Escalation

The spec gate in step 2 stops you: an issue with no checkable outcome goes back to a
person. Once the spec is clear, a choice it doesn't settle (a name, a library already in
the project, how to split a function) does not stop you. Take the conservative option: the
one that changes least, is easiest to undo, and follows what the code already does. Keep
going, and record it under "Decisions and tradeoffs" in the pull request. Stop and ask
only for what can't be undone: deleting data, a migration on shared data, a public API
change, a new dependency, anything that spends money.

### Working beside other sessions

Other agents and people work in this repository at the same time, each in their own
worktree.

- Stay in your own worktree. Never edit, reset, or clean another one.
- When you hand work to several agents, commit first (their worktrees start from your last
  commit), give each one that writes its own worktree and its own files, then merge their
  branches into yours and verify the combined result yourself: each piece passing alone says nothing about
  them together.
- Stage paths by name: never `git add -A`, `git add .` or `git commit -a`, which sweep up
  another session's files.
- Commit a lockfile only when the change means to move dependencies.
- Before a command that touches something shared (a database, a deploy, a branch on the
  remote, a cache), say so plainly in your message first.

### Same mistake twice? Add a check

When a mistake repeats, fix the harness, not only the code. Use the first of these that
fits:

1. A type that makes the bad state impossible to write
2. A lint or import-boundary rule that fails the build
3. A hook that refuses the action and names the right one
4. A ratchet or budget that stops it getting worse
5. A line in this file, only for a rule no tool can check, naming the issue where the
   mistake happened so the next person knows why it is there

`{{EXEC}} hiro-harness report` lists what the hooks refused in this checkout, with the
repeats first, the reverts and fix-ups in git, and the rules only a reviewer checks. Prove
a new check by running it on the real past mistake: it must fail, and its message must name
the fix. Keep one table of the project's rules and what enforces each
one; a rule in it that nothing enforces, and that was broken again, is a repeat.

### Done means

- [ ] `{{VERIFY}}` exits 0 locally and in CI
- [ ] Each acceptance criterion was checked in the running app, and what it saved was confirmed
- [ ] Each ticked criterion in the pull request carries its evidence: `- [x] <criterion> — <how it was checked>`
- [ ] An agent that did not write the change compared the old and new behaviour and passed it
- [ ] No test skipped and no baseline lowered without a reason a person recorded
- [ ] A mistake made twice now has a check
- [ ] Merged and deployed, or behind a flag with a rollout plan
- [ ] The ClickUp task has the PR link and a one-line summary; lasting decisions are in the project docs

Don't say a change is done, fixed or passing without having just run the command that
proves it and read its output. Quote the output in your report.
<!-- hiro-harness:end -->
