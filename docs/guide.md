# hiro-harness guide

This is the full manual. If you only want to try the tool, the [README](../README.md) is enough.

hiro-harness is a dev dependency for repositories where AI agents write code. It adds one command,
`verify`, and puts it in the places an agent has to pass: the end of its turn, the commit, the pull
request and CI. When `verify` exits 0 the work can move on. When it does not, the agent gets the
output and carries on fixing.

```
 task ──▶ branch ──▶ code + tests ──▶ verify ──▶ second agent ──▶ pull request ──▶ CI
                          ▲              │ red         │ FAIL                       (decides)
                          └──────────────┴─────────────┘
```

People do two jobs: they write the task, and they judge the result.

## Contents

- [Set it up](#set-it-up)
  - [Before you start](#before-you-start)
  - [In a new project](#in-a-new-project)
  - [In an existing project](#in-an-existing-project)
  - [Let Claude Code finish the setup](#let-claude-code-finish-the-setup)
  - [By hand](#by-hand)
  - [Installer options](#installer-options)
  - [Files it adds](#files-it-adds)
  - [Your part of the setup](#your-part-of-the-setup)
- [A day with it](#a-day-with-it)
  - [From task to merged pull request](#from-task-to-merged-pull-request)
  - [Name the branch](#name-the-branch)
  - [Write the commit](#write-the-commit)
  - [Fill in the pull request](#fill-in-the-pull-request)
  - [Move a release forward](#move-a-release-forward)
  - [Run several agents at once](#run-several-agents-at-once)
  - [Without a person at the keyboard](#without-a-person-at-the-keyboard)
  - [Skills the agent can use](#skills-the-agent-can-use)
- [Independent verification](#independent-verification)
- [What verify checks](#what-verify-checks)
  - [Choose a tier](#choose-a-tier)
  - [The checks, in the order they run](#the-checks-in-the-order-they-run)
  - [Figures that only improve](#figures-that-only-improve)
  - [When a pass is reused](#when-a-pass-is-reused)
  - [Which layer stops what](#which-layer-stops-what)
- [Browser tests](#browser-tests)
  - [Write a spec that counts](#write-a-spec-that-counts)
  - [Keep specs in step with the app](#keep-specs-in-step-with-the-app)
  - [Adopt the browser rules on an old suite](#adopt-the-browser-rules-on-an-old-suite)
- [Language notes](#language-notes)
  - [Python](#python)
  - [React Native and Flutter](#react-native-and-flutter)
  - [Coding standards](#coding-standards)
- [Configuration reference](#configuration-reference)
- [Command reference](#command-reference)
- [CI and branch protection](#ci-and-branch-protection)
- [When it refuses you](#when-it-refuses-you)
- [Upgrading and health checks](#upgrading-and-health-checks)
- [Limits](#limits)
- [Working on the harness itself](#working-on-the-harness-itself)

## Set it up

### Before you start

You need:

- git, and Node 20 or newer
- one of pnpm, npm, yarn or bun
- the GitHub CLI, logged in with `gh auth login`, to open pull requests
- `@playwright/test`, if the project is a web app
- the normal tools of any other language you use, see [Language notes](#language-notes)

hiro-harness itself pulls in no other packages. The repository is public, so installing it takes no
token, on your machine or in CI. The one exception is a private copy: give CI a secret called
`HARNESS_TOKEN`, holding a fine-grained token with read access to that copy's contents. The workflow
that `init` creates picks it up when it exists.

### In a new project

Create the app with its own scaffolding tool (`create-next-app`, `npm create vite`,
`create-expo-app`, or whatever your server framework offers). Then, in its top folder:

```bash
npx github:HiroLabz/hiro-harness install      # or: pnpm dlx github:HiroLabz/hiro-harness install
```

The installer works out what it can and asks about the rest. Each question already has an answer
filled in, and Enter accepts it. It then adds the dependency, creates the project files and runs
`doctor`. If the folder is not a git repository yet, it becomes one.

Now run the gate and fix whatever it lists:

```bash
pnpm run verify:changed     # only what your branch touched
pnpm run verify             # everything, the same as CI
```

Examples in this guide use pnpm. npm, yarn and bun have the same scripts. npm needs an extra `--`
before a script's options: `npm run pr -- --update 42`.

### In an existing project

Use the same command. Your own `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json` and pull request
template stay, and the harness adds its parts to the first three. If husky or lefthook already runs
your git hooks, the harness is called from there and does not take over.

Old code gets a gentle start. The comments rule looks at new lines only, existing specs without a
screenshot are put on an exemption list, and test counts are compared with your base branch. Still,
the first complete `verify` is often red, because it needs scripts or tools the project lacks, such
as a `typecheck` script or Playwright.

Repositories with no JavaScript (Dart, PHP or Python) get a minimal private `package.json`. Its only
purpose is to hold this dependency. The installer will not run in your home folder, or in an
ordinary folder that contains other git repositories.

`init` also reads the workflows you already have:

- **Node version.** CI uses `.nvmrc` or `.node-version`, then the version your other workflows name,
  then the lowest one `volta` or `engines.node` allows. It never uses a moving label like `lts/*`.
- **Title check.** If `action-semantic-pull-request` lists its own types, they become `commit.types`,
  so a title cannot satisfy one tool and fail the other.
- **Repeated work.** If a workflow already runs your lint or tests on pull requests, `init` names it.
  Remove the overlap, or move the `verify` and `gate` jobs into that file. Keep the name `gate`.

**A pull request template of your own** is kept, and `init` lists the sections `pr` needs that yours
lacks. Add those headings anywhere in it. Your other sections can stay, in any order.

**A `CLAUDE.md` in a folder above the repository** is loaded by Claude Code too. When the two
disagree about branches, commits or tests, this repository's `AGENTS.md` should win: write that
sentence in the outer file.

### Let Claude Code finish the setup

After the files are in place, somebody has to describe the project and wire up missing scripts. If
the `claude` command is on your PATH, the installer offers to start it with
`claude "/harness-setup"`. That skill:

1. reads `hiro-harness doctor --json` and works through the errors one by one
2. adds the `package.json` scripts the steps call, using tools you already have
3. sets Playwright up, for a web app
4. reads the code to write the project parts of `AGENTS.md` and `verify-app/app.md`
5. adjusts the cheaper commands for the changed tier
6. repeats `verify:changed`, and after it `verify`, until both are green

It asks you first about CI secrets, branch protection, any new tool, and anything that would weaken
a check. Prefer to do this yourself? Take the `auto` option and follow the list `doctor` prints.

### By hand

```bash
pnpm add -D github:HiroLabz/hiro-harness#v0.7.0      # add -w in a pnpm workspace
pnpm exec hiro-harness init
pnpm exec hiro-harness doctor
```

If you have this repository checked out, you can call the installer by its path. The project then
depends on `file:<checkout>`:

```bash
node ~/Developer/hirolabz/hiro-harness/bin/hiro-harness.mjs install
```

### Installer options

```
hiro-harness install [dir] [--yes] [--dry-run] [--preset P] [--pm M] [--base B]
                      [--hooks H] [--package SPEC] [--issue CU-86abc123]
                      [--setup auto|claude] [--no-install]
```

| Flag | Its question, and where the default comes from | Values |
|---|---|---|
| `--preset` | The kind of app, read from dependencies in the root and in all workspace packages, then from other languages' manifests | `nextjs`, `react-vite`, `node`, `react-native`, `library`, `flutter`, `dart`, `php`, `python` |
| `--pm` | The package manager: the `packageManager` field first, a lockfile second | `pnpm`, `npm`, `yarn`, `bun` |
| `--base` | The branch that work starts from: `development` when there is one, otherwise the default branch of the remote | any branch name |
| `--hooks` | How git finds the hooks. Husky, lefthook or a `core.hooksPath` of your own selects `integrate` | `githooks` (sets `core.hooksPath` to `.githooks`), `integrate` (your hook manager calls them), `none`, `auto` |
| `--setup` | Who does the remaining work. `claude` when that command is found | `claude`, `auto` (you do it) |
| `--issue` | Asked only on a protected branch. With an id, the installer first creates `feature/<ID>-adopt-hiro-harness` | a task id, or nothing |
| `--package` | Not asked. The dependency to add: `github:HiroLabz/hiro-harness#v<version>`, or `file:<checkout>` from a local copy | a tag, a tarball URL or a path |
| `--yes` | Accept all the defaults | |
| `--dry-run` | Show the plan and the files `init` would touch. Nothing is written | |
| `--no-install` | Skip the dependency step, because the package is already in `node_modules` | |

Good to know:

- Without a terminal (in a script, in CI, or run by an agent) nothing can be asked. You get the plan
  and exit code 2. Pass `--yes` to continue. Other flags can change single answers, but they do not
  replace `--yes`.
- The installer stops early, with the fix, when it finds no manifest it knows (`package.json`,
  `pubspec.yaml`, `composer.json`, `pyproject.toml` or `requirements.txt`), when it is not at the
  top of the repository, or when the project uses Yarn Plug'n'Play. Hooks need a real `node_modules`
  folder, so Yarn users set `nodeLinker: node-modules`.
- pnpm workspaces get `-w` on the add command automatically.
- Files are written by the copy that was just installed, so they fit the version in your lockfile.
- Exit code 0 means `init` worked. Whatever `doctor` still complains about is printed under "Next".
- `init` also accepts `--hooks lefthook`, which writes a `lefthook.yml` for you. See `hooks` in the
  [Configuration reference](#configuration-reference).

### Files it adds

The checks stay in `node_modules/hiro-harness`. Your repository receives only small launchers, text
for the agent and settings, so your linter has no harness source to complain about.

**Owned by the harness.** Each `init` writes these again, so do not edit them:

| Path | Purpose |
|---|---|
| `AGENTS.md`, `CLAUDE.md`: the part between the `hiro-harness` markers | The workflow for the agent. Text outside the markers is never touched |
| `.claude/settings.json`: the harness's own hook entries | Connects Claude Code's hooks. Entries from you or other tools remain. It also adds the verifier's commands to `permissions.allow`, see [Without a person at the keyboard](#without-a-person-at-the-keyboard) |
| `.claude/harness-hook.mjs` | Starts the installed package for each of those hooks, and copes when it is missing |
| `.githooks/pre-commit`, `commit-msg`, `pre-push` | Short scripts git runs. With no installed package they fail with a clear message |
| `.claude/skills/`: `SKILL.md` in `harness-setup/`, `verify-app/`, `maintain-docs/`, plus `e2e-tests/` in web apps | Skill instructions. If you wrote a skill with the same name, yours wins |
| `.claude/skills/engineering/`, `.claude/agents/independent-verifier.md` | Playbooks, and the agent that judges changes. Your own version, if any, wins here too |

**Owned by you.** Created when absent and left alone afterwards:

| Path | Purpose |
|---|---|
| `harness.config.json` | All the settings |
| `harness.baseline.json` | Exemptions, recorded drops and tracked figures. Test counts are not in it |
| `.claude/skills/verify-app/app.md` | Notes on this app: starting it, logging in, checking its health, reading its data |
| `.claude/skills/verify-app/features/README.md` | Index of the feature map, with a template for one recipe |
| `.claude/skills/e2e-tests/e2e.md` | Web apps: how the end-to-end stack starts, and its data |
| `docs/agents/README.md`, `docs/agents/standards/` | Where area notes go, and one coding standard per language |
| `.github/workflows/verify.yml`, `.github/pull_request_template.md` | CI, and the body the `pr` command expects |
| `package.json` scripts: `verify`, `verify:changed`, `verify:staged`, `verify:fast`, `pr`, `promote`, `prepare` | Short names for the commands. A script you already have is kept, and `init` tells you about the clash |

Two parts of `verify.yml` are exceptions. If a branch from `branches.protected` or `branches.base` is
missing from its branch lists, the next `init` adds it. Nothing else in the file is touched.

One setting lives outside the files: `git config core.hooksPath .githooks`. `init` sets it, and the
`prepare` script (`git config core.hooksPath .githooks || exit 0`) sets it again on each install.
Git shares this setting between all worktrees of a clone, so a worktree on an older branch without
`.githooks/` runs no hooks. If `extensions.worktreeConfig` is on, `init` and the session hook write it
for the current worktree only. The `prepare` script still writes the shared one.
With `integrate` and husky, a line in every `.husky/` file calls the scripts instead.

### Your part of the setup

- **Describe the project in `AGENTS.md`.** Say what it is, where things live, and which odd-looking
  conventions are intended. As you learn about tricky areas, give each its own file in
  `docs/agents/`. The README in that folder shows the format.
- **Make GitHub enforce it.** Protect your long-lived branches and require the `gate` check, as
  described in [CI and branch protection](#ci-and-branch-protection).
- **Give CI its services.** If tests need a database or environment variables, add them to the
  workflow. The generated file is only a first version.
- **Turn repeated mistakes into checks.** Try a type first, then a lint or import rule, then a hook,
  then a ratchet. Write a sentence in `AGENTS.md` only when no tool can do it.

## A day with it

### From task to merged pull request

1. **A person assigns a ClickUp task.** Without one there is no valid branch name.
2. **The agent reads the task.** It looks for the wanted outcome, criteria that can be tested, and
   the limits of the work. If one is missing it asks and does not guess.
3. **The agent proposes a plan** on a fresh branch in its own worktree. A person reads it before
   code is written.
4. **The agent writes a failing test, then the code.** Guards refuse shortcuts as they happen.
5. **`verify:changed` goes green**, and the agent tries each criterion in the running app. The Stop
   hook runs the same tier when the agent wants to end its turn.
6. **Review.** The agent runs an AI review and works out the blast radius. A second agent then
   compares the old and new behaviour, see [Independent verification](#independent-verification).
7. **`pr` opens the pull request**, CI runs the full gate, and a person merges. The agent links the
   pull request in ClickUp and leaves a one-line summary there.

As commands:

```bash
git worktree add ../web-CU-86abc123 -b feature/CU-86abc123-add-login-form origin/development
# plan, failing test, code
pnpm run verify:changed       # as often as you like
pnpm run verify               # the whole gate, worth it before a wide change goes up
git add <the files you changed>
git commit -m "feat(auth): add login form"       # hooks run verify:staged and add "Refs: CU-86abc123"
git push -u origin feature/CU-86abc123-add-login-form
pnpm run pr --title "feat(auth): add login form" --body-file pr-body.md
# later, after more commits are pushed
pnpm run pr --update 42
```

### Name the branch

The pattern is `<type>/<ISSUE-ID>-<short-slug>`. Types are `feature` and `fix`, and `bugfix` is
accepted as another name for `fix`. The slug is lower case, with hyphens between words. Start from `development` and merge back to it:

```
feature/CU-86abc123-add-login-form
fix/CU-86abc124-crash-on-empty-upload
```

Two shapes of task id are valid:

| Shape | Example | Notes |
|---|---|---|
| `CU-<task id>` | `CU-86abc123` | Works in every workspace. Take the id from the end of the task's address (`app.clickup.com/t/86abc123`) |
| custom id | `KYS-42` | Only if your ClickUp workspace uses custom task ids |

ClickUp's GitHub integration recognises these ids and attaches branches, commits and pull requests
to the task. hiro-harness never talks to ClickUp. It checks that an id is present, nothing more, so
the agent still has to move the task itself. Made-up ids such as `CU-0trial` or `CU-1` are refused,
because no ClickUp id is that short or starts with a zero. To allow another tracker's ids, change
`issuePattern`. If your team works without task ids, set `issueRequired` to `false`: `feature/add-login`
is then valid, and an id you do write is still used.

You cannot commit to `main`, `staging` or `development`, or push to them, because they are
protected. A brand new repository is the exception: its very first commit, and the push that creates
the branch, go through.

### Write the commit

Messages follow Conventional Commits, and so does the pull request title, since squash merging turns
it into a commit:

```
feat(auth): add password reset form

Members who forgot their password had to email support. The form sends
a reset link that expires after an hour.

Refs: CU-86abc123
```

- **First line:** `<type>(<optional scope>): <summary>`, no longer than 72 characters.
- **Type:** one of `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`,
  `revert`.
- **Summary:** write a command in lower case ("add", not "Added") and leave off the final full stop.
- **Body:** optional. Keep line two empty, then explain the reason for the change.
- **Task:** if you do not mention the id, the hook takes it from the branch and appends
  `Refs: <ISSUE-ID>`.
- **Breaking change:** put `!` in front of the colon and a `BREAKING CHANGE:` line in the body.

Messages that git generates (merges, reverts, `fixup!`, `squash!`, `amend!`) are not checked. The
types and the length can be changed under `commit`.

### Fill in the pull request

Copy `.github/pull_request_template.md`, complete it, and pass it with `--body-file`. The `pr`
command refuses to continue until all of this is true:

- The branch name is valid, everything is committed, and the same commit is on the remote.
- A `--changed` or full run of verify passed on this code. `--fast` is not enough. Edits to docs
  after that run are fine.
- The target is `branches.base`, and the title passes the commit rules.
- The body names the task.
- **Acceptance criteria** lists at least one box, all are ticked, and each carries evidence after
  the text: `- [x] <criterion> — <how it was checked>`. A plain hyphen or a colon works as the
  separator. Evidence shorter than 10 characters is refused.
- **Blast radius** has a line `Safe because: <fact> — <proof, or unproven>`, or `None: <why>` if
  nothing outside the feature can be affected. A missing or unproven proof prints a note and does
  not block. Templates older than 0.5.0 say "Affected boundaries" here. That still works, with a
  reminder to rename it.
- **AI review** is not empty.
- **Screenshots** (web apps) points to an image that exists in the checkout, or explains
  `Not applicable: <why>`.
- **Test steps** is a numbered list a person can follow in the app. Only needed when
  `pr.requireTestSteps` is on and the branch has a `feat` or `fix` commit.
- An independent verdict covers the code, when `review.independentVerdict` is on.

Leave the "Verification" and "Independent verification" sections out. The command writes both from
its own records. With `--dry-run` it runs the same checks and prints the finished body, but creates
nothing. Use `--draft` for a draft pull request.

After another push, run `pr --update <number>`. It replaces both sections with the proof for the new
commit, and checks that the number belongs to your branch and that its head is the verified commit.

### Move a release forward

`promote` opens the pull request between two protected branches, for example from `development` to
`staging`:

```bash
hiro-harness promote --from development --to staging
```

The allowed direction runs from `branches.base` towards the first entry of `branches.protected`: by
default `development`, `staging`, `main`. The command needs a successful `gate` check from GitHub
Actions on the source branch's head. It refuses if the target has commits the source lacks, if there
is nothing new, or if such a pull request is already open. `--dry-run` prints it. The command never
merges: a person does, with a merge commit, because a squash would make the next promotion fail.

### Run several agents at once

Each piece of work has to pass verify, however many agents produced it. Who runs verify depends on
where the agent works:

| Agent | Its check |
|---|---|
| Shares the session's checkout | None when it finishes. The session's Stop hook checks all the edits together at the end |
| Has its own git worktree | `subagent-stop` runs verify there as the agent finishes. Failures return to that agent, which has its own attempt counter. Committing first is no way around it |
| Only reads: `Explore`, `Plan`, the independent verifier | None, since it changes nothing |

Practical points:

- Commit before you delegate. New worktrees contain your last commit and none of your unsaved work.
- `init` writes `worktree.baseRef: "head"` to `.claude/settings.json` if you have no value there.
  Otherwise Claude Code would start agents from the default branch, missing your task's commits.
- Claude Code names an agent's branch `worktree-…`. Commits are allowed on it and receive the task
  id of the branch in the main checkout. Pushing it is refused. Merge it into the task's branch.
- After merging, verify again. Two changes can each be fine and still conflict in behaviour. CI also
  tests the combined pull request.
- Different worktrees can verify at the same time, each with its own coverage files and records. In
  one checkout, only one run is allowed.
- Guards cover every worktree, including edits that use an absolute path.
- The harness lists `.claude/worktrees/` in your local `.git/info/exclude`, so agents' files do not
  show up as yours.
- Fresh worktrees have no `node_modules`. Inside `.claude/worktrees/`, Node and the hooks fall back
  to the main checkout's packages. If a tool is still missing, the agent runs an install.

### Without a person at the keyboard

In `claude -p`, in CI, or under a tool that starts agents, nobody can answer a question. The same
rules hold, with these differences:

- **The Stop hook still runs.** We tried it: a `claude -p` session that broke a check was sent back to
  work. `--bare` and `"disableAllHooks": true` switch hooks off, and then only the git hooks and CI
  are left.
- **The prompt counts as approval of the plan.** The agent writes its plan first, repeats it under
  "Decisions and tradeoffs" in the pull request, and does not wait.
- **Commands must be allowed in advance.** `init` allows the ones the independent verifier needs:
  reading git history, a worktree under `/tmp/hiro-harness/`, installing in that folder, and this
  package's own `verify`, `verdict`, `doctor` and `blast-radius`. None of them commits, pushes or
  opens a pull request. Rules you have denied stay denied.
- **The folder has to be trusted.** Claude Code ignores a repository's `permissions.allow` until
  somebody has opened the folder once and accepted the trust question.
- **Your app's own commands** differ per project, for example starting its server. Add them to
  `permissions.allow` yourself, or the verifier reports the criterion as not verified.

**If another tool opens the pull requests**, `pr` is not there to add the proof. Take it from here and
put it in the body:

```bash
npx hiro-harness verdict section
```

It prints the `## Independent verification` part CI looks for, and exits 1 without a passing verdict
for the current code. CI refuses a section written for older code.

### Skills the agent can use

`init` places these under `.claude/skills/`. Claude Code picks one by its description, or you type
its name, such as `/verify-app`.

| Skill | Use it to | What happens |
|---|---|---|
| `verify-app` | Show that a change works, or run and demo the app | Checks the app's health, follows the recipe for that feature, uses Playwright or real API requests, saves before and after screenshots and a trace, then looks at the stored result |
| `engineering` | Handle larger work: plans, stubborn bugs, refactors, parallel agents, thorough reviews | Sends the task to one of its playbooks, which are adapted from pstack |
| `e2e-tests` | Write or repair a Playwright spec (web apps) | Gives the layout, fixtures and debugging method, see [Browser tests](#browser-tests) |
| `maintain-docs` | Refresh docs after many merges, before handing over, or when behaviour changed | Compares each statement with the code, corrects the text, and files a task if the code is what looks wrong |
| `harness-setup` | Finish or repair an installation | See [Let Claude Code finish the setup](#let-claude-code-finish-the-setup) |

Three files in `.claude/skills/engineering/methods/` support the checks directly:

- `blast-radius.md`: what could this change damage elsewhere? It covers message formats, saved data,
  timing, configuration and library internals, and ends with one proven fact that makes the change
  safe. That fact goes in the pull request. Useful before a risky design, too.
- `maintain-verification-skill.md`: compares the whole feature map with the source and drives every
  recipe. Outdated recipes get fixed, and real product bugs become tasks. Run it before a release,
  after a busy period, or when a recipe breaks for no clear reason.
- `correct.md`: starts from the repeats in `hiro-harness report`, or from a correction a person had
  to give twice. It groups them, prevents each group at the strongest level available (design, type,
  lint or hook, test, and a written rule as the last choice), and tests the new check against an old
  mistake.

**The feature map** is the folder `.claude/skills/verify-app/features/`: a recipe for every action a
user can take. A recipe explains how to reach the feature, how to operate it and what proves
success. It belongs to your project, together with `app.md`. The method in `SKILL.md` belongs to the
harness and improves when you upgrade. Agents are told to add missing details to your files while
they work.

The skill produces specs and screenshots. `verify` and `pr` are the ones that insist on them.

## Independent verification

An author is a poor judge of their own change. So before a pull request, a fresh agent called
`independent-verifier` receives the acceptance criteria, the base branch and the head commit. It
starts both versions, performs the same actions on each, and records one of three results: PASS,
PASS+NOTES or FAIL. The method comes from pstack's Shipping playbook.

Read the latest result with `hiro-harness verdict show`.

**When it is needed.** Every `harness.config.json` that `init` creates today has it on. If yours is
older, add `"review": { "independentVerdict": true }` to it. Branches that change only docs need no
verdict.

**How long it lasts.** A verdict holds until the code it examined changes. These keep it: docs, the
files in `review.keepVerdict` (tests and check settings), and files that only a merge from the base
branch changed. Any other change needs a new verdict, followed by `pr --update <number>`. That check
covers what changed since the last verdict, not the whole branch again.

**Who can record one.** The bash guard accepts `verdict record` from that subagent alone. The same
guard stops the subagent from committing, pushing, merging, rebasing or resetting.

**Where it is checked.**

- `pr` stops without a passing verdict. With one, it copies the report into the body.
- CI looks for the section in the visible body. The commit named there must be part of the pull
  request and hold the same code as the head, apart from docs. If the section claims the branch is
  "only docs", CI confirms it.
- The workflow has to run on `edited` pull requests to see an updated body. Workflow files created
  before 0.3 lack that type. Add it, because re-running the old job only reads the old body.

**What it cannot promise.** The guard exists only inside Claude Code. A person, or another tool,
could write the record directly, and CI cannot see who the author was. So read the report.

## What verify checks

### Choose a tier

| Command | Steps it runs | Enough for a pull request? |
|---|---|---|
| `verify --staged` | Steps with a `staged` command, on staged files. Before them: skipped tests, retries, comments and markers, read from the staged copies | No |
| `verify --changed` | Steps not marked `"tier": "full"`, if `paths` matches a file you changed. `{files}` in the `changed` command becomes the list of those files | Yes |
| `verify --fast` | All steps except the full-tier ones, over the whole project | No |
| `verify` | All steps | Yes |

The changed tier covers what the branch changed and never grows into a full run: the whole suite
runs in CI, on every pull request. If you touch only `docsOnly` files, no step runs, and a step whose
matching files were all deleted is left to CI. A project that wants the old behaviour names files in
`fullRunTriggers`: a change to one of them makes `--changed` a full run. A step that has
no `changed` command uses its normal `run` command.

### The checks, in the order they run

Checks 1 to 12 are quick, so verify runs all of them and lists every problem before it stops. Your
steps come after that, and the first failing step ends the run. `--keep-going` runs the others too.

1. **Skipped tests.** `.skip`, `.only`, `.todo`, `xit`, `fit` and their equivalents in other
   languages fail, unless the same line or the previous one says `// harness-allow: <reason>`.
2. **Retries** (`checks.retries`, on unless you turn it off). A test that needs a second try is
   broken. verify looks in these places:
   - vitest, Playwright, jest, stryker and vite configs: `retry:` or `retries:` set to anything
     except `0`, `false` or `true`
   - JavaScript tests: `{ retry: 3 }`, `.retries(2)`, `describe.configure({ retries })`,
     `jest.retryTimes(2)`
   - `package.json` scripts and verify steps: `--retry`, `--retries`, `--reruns`
   - pytest: `flaky(reruns=…)`, or `--reruns` in its options
   - Dart: `@Retry`, or `retry:` in a test or `dart_test.yaml`
3. **Comments** (`checks.comments`), on lines this branch added. Refused are `TODO`, `FIXME`, `XXX`
   and `HACK`, and comments that silence a tool: `istanbul ignore`, `c8 ignore`, `v8 ignore`,
   `@ts-ignore`, `eslint-disable`, `biome-ignore` and the Python, Dart and PHP counterparts. Set
   `checks.markers` to `"all"` to forbid the four markers in all source files, old lines included.
4. **Migrations** (`checks.migrations`). Those on the base branch are frozen: no edit, rename or
   deletion. New ones have to sort after the newest of them.
5. **Feature map** (`checks.featureMap`). Every recipe is in the index, contains its three required
   sections, and mentions only files that exist. By default you get a note when your branch changed
   a file that a recipe mentions. With `featureMap.require`, a `feat` or `fix` branch has to update
   that recipe, and a new file matching `featureMap.screens` has to appear in some recipe.
6. **Changelog** (`changelog.file`). A `feat` or `fix` branch adds a line with its task id under
   `## [Unreleased]`.
7. **Spec update** (`e2e.requireSpecUpdate`). App code changed, so a spec changed too.
8. **Screenshots** (`e2e.requireScreenshots`), **accessibility** (`e2e.requireAxe`) and **routes**
   (`e2e.pageRoutes`, `e2e.apiRoutesCommand`). See [Browser tests](#browser-tests).
9. **Baseline**, with `--check` only. Fails if the branch made `harness.baseline.json` more lenient.
10. **File length** (`checks.maxLines`). No source file exceeds the limit in lines of code. On first
    use, verify lists the files that are already too long. They can get shorter but not longer.
11. **Tracked figures** (`ratchet`), except coverage. See the next section.
12. **Test counts.** The branch has at least as many test files and test cases as the commit where
    it left the base. verify counts both sides from git, so there is no number to maintain. If tests
    really must go, a person runs `--allow-drop "<reason>"` and commits the updated baseline.
13. **Your steps**, one after another. You see their output live. On failure, verify prints the
    names of the failing tests, or the last 100 lines if it finds none. The same text is saved in
    `<git-dir>/harness/last-failure`, where the Stop hook reads it. Add `"expect": "tests"` to a
    step so that a run with zero tests counts as a failure. For the step's `changed` command, zero
    related tests is normal and only noted.
14. **Coverage of new lines** (`coverage.changedLines`). Tests executed every statement and branch
    you added. Skipped by `--fast`.
15. **Coverage figures** (`ratchet.coverage`). Whole-suite numbers, so only `--fast` and full runs
    compare them.

### Figures that only improve

Turn one on under `ratchet` with `true`, or with an object that overrides its options. The first run
stores the current value under `figures` in `harness.baseline.json`. From then on a worse value
fails, and the message shows the files and lines behind it. A better value replaces the stored one,
and you commit the file with your change.

| Key | What is counted | Options and defaults | Extra requirement |
|---|---|---|---|
| `suppressions` | Comments that silence a tool: `biome-ignore`, `eslint-disable`, `@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`, `istanbul`/`c8`/`v8 ignore`, `# noqa`, `# type: ignore`, `// ignore:`, `@phpstan-ignore` and similar | `ignore` | |
| `coverage` | `coverage.statements`, `.branches`, `.functions`, `.lines`. Higher is better | reads `coverage.report` | A test step that produces the report |
| `budgets` | `budgets.longFunctions`, `budgets.manyParams`, `budgets.typeAssertions` (`as`, but not `as const`), `budgets.envReads` (`process.env`). Tests are left out | `maxFunctionLines` 80 (the function's own non-blank lines), `maxParams` 4, `paths` `["src/**"]`, `ignore` | `typescript` in the project |
| `duplication` | `duplicatedLines`: lines inside copied blocks | `minTokens` 50, `paths` `["src"]`, `ignore` | `jscpd` in the project |

Accepting a worse value is up to a person: `verify --allow-drop "<reason>"` saves the new number
with the reason. In CI, somebody then has to approve it on the pull request.

### When a pass is reused

A green run stores an id for the exact files it tested, the tier, and the base commit. The Stop hook
and `pr` compare your files with that record, so an old green result never covers new code. Two
details:

- If the run itself changed a file that git tracks or would add, the pass is not stored. Build
  output belongs in `.gitignore`.
- Changing only docs keeps the pass valid.

`verify --reuse`, which the git hooks use, skips the ratchet, the browser checks and the steps when
the same files already passed the same tier (or a full run) against the same base. Checks that
depend on commits, the branch name or docs run again, among them the feature map, the changelog and
the spec update. The flag has no effect in CI, or together with `--check` or `--allow-drop`. Running
`verify` yourself without it always does the full job.

To protect shared files such as coverage reports, a checkout runs one verify at a time. The lock is
`<git-dir>/harness/verify.lock`. A second run exits immediately and gives the process id of the
first. Commits are not held up, as the staged tier ignores the lock.

### Which layer stops what

There are three layers. Claude Code hooks react within seconds, on one machine. Git hooks work for
people and for every agent tool. CI has the final word.

**Verify's own checks.** The Stop hook runs the changed tier and CI runs `verify --check`. Both
apply the list above, but full-tier steps and the baseline check wait for CI. Other differences:

| Check | Also earlier | Differences |
|---|---|---|
| Skipped tests | The edit is refused; `pre-commit` | |
| Retries, comments, markers | `pre-commit` | |
| Test counts | A hand-edited baseline and `--allow-drop` are refused | CI also fails a loosened baseline that nobody approved |
| Coverage figures | | Fast and full runs only, so the Stop hook's default tier skips them |
| Spec update | A commit with an `E2E-Not-Needed:` trailer is refused | |
| Advisories and bundle size | | Only if you add `hiro-harness audit` or `hiro-harness bundle` as a step |

**Workflow rules.**

| Rule | In Claude Code | In git | In CI |
|---|---|---|---|
| Valid branch name with a task id | Creating another name is refused | `pre-commit`, `pre-push` | `check-pr` |
| Protected branches stay untouched | A warning as the session starts | `pre-commit`, `pre-push` | Your GitHub branch protection |
| Commit format | | `commit-msg` | `check-pr`, on the title |
| Pull requests carry proof | `gh pr create` is refused | | `check-pr`, on the independent verdict |
| Test steps in the body | | | Not in CI: `pr` checks it when you open the pull request |

**Attempts to go around it.** The bash guard refuses these commands from the agent:

- `--no-verify`, or a shortened form of it, on commit, push or merge. It also finds them behind
  `if`, `!`, `timeout`, `xargs`, `bash -c` and `eval`.
- Changing where git looks for hooks: setting, clearing or injecting `core.hooksPath` through
  `git config`, `git -c`, `--config-env` or `GIT_CONFIG_*`, and opening the git config in an editor.
- Turning lefthook off with `LEFTHOOK=0`, `LEFTHOOK_EXCLUDE` or `lefthook uninstall`.
- Writing to `.githooks/`, to `harness.baseline.json`, to `<git-dir>/harness/last-*` or to the
  stored verdict, with a redirect, `tee`, `cp`, `mv`, `rm`, `sed -i` and similar tools. The edit
  guard protects the baseline from Claude Code's Edit tool as well.

All refusals go into a log. `hiro-harness report` reads it back.

A person may still type `--no-verify` in their own terminal. This is on purpose, because CI runs the
same checks and has no such option.

## Browser tests

With the `nextjs` and `react-vite` presets, visible behaviour has to be shown in a real browser. The
rules are split between tools and people:

| Expectation | Who makes sure |
|---|---|
| There is a Playwright test in `e2e/` for each criterion a user can see | The agent, told by `AGENTS.md`, and your reviewer |
| Specs run with the gate | The step named `test:e2e` |
| Specs take a screenshot, and run an axe check with it | `verify`, which names those that do not |
| Somebody opened the images | The agent, before it ticks a criterion |
| The pull request names its images | `pr`, which also checks that the files exist |
| Reviewers can download them | CI, in an artifact called `playwright` with `test-results/` and `playwright-report/` |

### Write a spec that counts

```ts
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('a member can ask for a reset link', async ({ page }) => {
  await page.goto('/reset');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('Check your inbox')).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/CU-86abc123/reset-link-sent.png', fullPage: true });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
```

Then name the image in the pull request:

```markdown
## Screenshots

- `test-results/screenshots/CU-86abc123/reset-link-sent.png`: the confirmation after sending
```

Exceptions are written down, so a reviewer sees them:

| Situation | Write |
|---|---|
| The spec has no screen, for example a JSON endpoint | `// harness-allow-no-screenshot: <reason>` in the spec |
| axe cannot judge this screen | `// harness-allow-no-axe: <reason>` in the spec |
| The whole pull request has no visible effect | `Not applicable: <why>` in its Screenshots section |

Images are build output. Add `test-results/` to `.gitignore` (Playwright's installer normally does)
and let CI store them.

The `e2e-tests` skill explains the recommended structure to the agent: shared fixtures in
`e2e/fixtures.ts`, specs at `e2e/tests/<area>/<feature>.spec.ts`, locators by role, assertions that
wait, a separate database filled through the API, one login saved with `storageState`, and a
`checkPage` fixture that does the screenshot and the axe check together. In CI it tests a production
build with `--fail-on-flaky-tests`, and it debugs failures without adding retries. Facts about your
own stack go in `.claude/skills/e2e-tests/e2e.md`.

### Keep specs in step with the app

| Rule | How verify decides | Way out |
|---|---|---|
| Page routes are visited (`e2e.pageRoutes`, on for `nextjs`) | It finds the App Router's `page.*` files and searches the specs for each address, such as `page.goto('/items')` | The `routesExempt` list from adoption day, which can only shrink |
| API paths are called (`e2e.apiRoutesCommand`) | It runs your command, reads the OpenAPI document it prints, and searches the specs for each path. For a FastAPI service on uv, `init` fills in the command, using `[tool.fastapi] entrypoint`, `app/main.py` or `main.py` | `routesExempt` as well |
| App changes include a spec change (`e2e.requireSpecUpdate`) | It fails a branch that touches `e2e.appPaths` and no spec. By default these are what a browser can show: `app/`, `pages/` and `components/`, with or without `src/` in front, and every `.tsx`, `.jsx`, `.vue` or `.svelte` file under `src/`, plus Python service code. A plain function in `src/lib/` asks for no browser test | A person commits with the trailer `E2E-Not-Needed: <reason>`. The agent is not allowed to |
| Screenshots have an axe check (`e2e.requireAxe`) | It searches specs that take a screenshot for `@axe-core/playwright` usage | The comment above, or `axeExempt` from adoption day |

A path counts as visited if a string in a spec contains it. Templates work: in
`` `${API_URL}/items/${id}` `` each `${…}` can be any value, and so can a dynamic part of the route
(`[id]`, `{item_id}`, `[...slug]`).

**Route helpers.** If the app builds addresses with functions, list their modules in
`e2e.routeHelpers`, for example `["src/lib/routes.ts"]`. verify imports each module, calls its
exported functions with placeholder arguments and collects its exported path strings. TypeScript
modules need Node 22.18 or newer, while `.js` and `.mjs` files have no such need. Specs are parsed
with the `typescript` package of your project. These count as visits:

- a call in code: `page.goto(routes.items.detail(item.id))`
- a path constant used as a value: `page.goto(routes.home)`

These do not: a name in an import, comment, string, regular expression or JSX text, a function that
is mentioned but not called, an alias (`const r = routes.items`), and any other way to build an
address.

### Adopt the browser rules on an old suite

On its first run `init` looks at the specs you have. Those without a screenshot go in
`screenshotExempt`, those without an axe check in `axeExempt`, and unvisited routes in
`routesExempt`, all in `harness.baseline.json`. Exempt entries do not fail. New specs and routes get
no exemption. As soon as an old one meets the rule, verify removes it from the list, and it cannot
return: CI rejects a branch that makes any of these lists longer.

The browser rules are off for the other presets, because Playwright cannot open a native app and a
server has no screen. `e2e.requireScreenshots` switches the main one in either direction.

## Language notes

| Stack | Detected through | Steps you get |
|---|---|---|
| TypeScript, JavaScript | `package.json` | the project's typecheck, lint, test and build scripts, with Playwright added for web apps |
| React Native, Expo | `react-native` or `expo` | typecheck, lint, test |
| Flutter, Dart | `pubspec.yaml` | `dart format`, then `flutter analyze` or `dart analyze`, then tests |
| PHP, Laravel | `composer.json` | a formatter (Pint, PHP-CS-Fixer or PHPCS), an analyser (PHPStan or Psalm), a test runner (Pest or PHPUnit) |
| Python | `pyproject.toml` or `requirements*.txt` | Ruff, ty or mypy, and pytest |

If the project does not list a tool, no step is made for it. Counting tests, finding skips and
judging comments works for each language above. Several of them can share one repository, and
workspace packages are read too.

### Python

`init` searches the root and two levels of folders below it for a `pyproject.toml`. A folder with
only a `requirements*.txt` counts at the root or one level down. The lockfile picks the runner:
`uv.lock` means uv, `poetry.lock` means `poetry run`, and neither means `python3 -m`.

These are the steps for a FastAPI service in `api/` that uses uv:

| Step | Listed tool | Full command | Changed and staged tiers |
|---|---|---|---|
| `api:lint` | `ruff` | `uv run --project api ruff check api` | `uv run --project api ruff check {files}` for `api/**/*.py` |
| `api:format` | `ruff` | `uv run --project api ruff format --check api` | the same with `{files}` |
| `api:typecheck` | `ty`, or `mypy` without it | `uv run --directory api ty check` | changed tier only, on any change in `api/` |
| `api:test` | `pytest` | `uv run --directory api pytest` | changed tier only, on any change in `api/` |

With Poetry or plain Python, commands run inside the project's folder over all its files, and mypy
is preferred if both type checkers are listed. If none of the tools is listed, `init` says so and
adds no step. You can write your own in `harness.config.json`.

How the shared checks read Python:

- Tests are functions or methods that start with `def test` (or `async def test`), in files called
  `test_*.py` or `*_test.py`.
- Skips are `@pytest.mark.skip`, `skipif`, `xfail`, `pytest.skip(…)`, `pytest.xfail(…)` and the
  matching `unittest` decorators.
- Silencing comments are `# noqa`, `# type: ignore`, `# pragma: no cover`, `# pyright: ignore`,
  `# ty: ignore` and `# mypy: ignore`. `# TODO` and the other markers count as well.
- A person allows one with `# harness-allow: <reason>`, on that line or directly above.
- Coverage of new lines is not available, because it needs an istanbul report. Use pytest-cov's
  floor.

### React Native and Flutter

If a React Native app has `.maestro/` or `e2e/`, or a Flutter app has `integration_test/` or patrol,
`init` turns `e2e.requireSpecUpdate` on: an app change needs a change in those tests. verify never
starts them, since they need a device or an emulator. Where CI has one, add a step.

### Coding standards

`init` puts a file for each language it found in `docs/agents/standards/`: `typescript.md`,
`react-native.md`, `python.md`, `dart.md` or `php.md`. They are yours to change afterwards. The
agent is told to read the right one before writing code. TypeScript and Python go furthest, covering
types, errors, module boundaries, tests, Next.js App Router, the generated API client, FastAPI and
SQLModel.

`doctor` warns, without failing, when a project's settings are weaker than the standard:

| It warns about | Do this |
|---|---|
| `tsconfig.json` missing any of `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch` | Turn them on and repair the new compile errors |
| ESLint without type-aware rules | Use typescript-eslint's `strictTypeChecked` with `projectService` |
| Ruff with only its default rules | Copy the `[tool.ruff.lint] select` list out of `python.md` |
| pytest without a coverage floor | Install `pytest-cov` and put `--cov-fail-under` in `addopts` |
| Dart without `strict-casts` | Set the strict modes from `dart.md` |
| PHP without static analysis | `composer require --dev phpstan/phpstan`, or `larastan/larastan` for Laravel |

## Configuration reference

Everything is in `harness.config.json`, in the root of the project. A setting you leave out keeps
its default. This is a web app with a Python API:

```jsonc
{
  "preset": "nextjs",
  "packageManager": "pnpm",
  "issuePattern": "CU-(?=[a-z]*[0-9])[1-9a-z][a-z0-9]{5,}|(?!CU-)[A-Z][A-Z0-9]*-[0-9]+",
  "issueRequired": true,
  "branches": {
    "base": "development",
    "protected": ["main", "staging", "development"],
    "types": ["feature", "fix"]
  },
  "commit": {
    "types": ["feat", "fix", "refactor", "perf", "test", "docs", "build", "ci", "chore", "revert"],
    "maxHeaderLength": 72
  },
  "hooks": "githooks",
  "e2e": {
    "requireScreenshots": true,
    "specPattern": "(^|/)e2e/.*\\.(spec|test)\\.[cm]?[jt]sx?$|\\.e2e\\.[cm]?[jt]sx?$",
    "screenshotPattern": "\\.screenshot\\(|toHaveScreenshot\\(|checkPage\\(",
    "screenshotDir": "test-results/screenshots",
    "requireAxe": true,
    "axePattern": "AxeBuilder|checkA11y|checkPage\\(|expectAccessible|toPassAxe",
    "pageRoutes": true,
    "apiRoutesCommand": "uv run --directory api python -c \"import json; from app.main import app; print(json.dumps(app.openapi()))\"",
    "requireSpecUpdate": true,
    "appPaths": ["web/app/**", "web/components/**", "web/src/**/*.{tsx,jsx,vue,svelte}", "api/**/*.py"]
  },
  "review": { "independentVerdict": true },
  "verify": {
    "steps": [
      { "name": "typecheck", "run": "pnpm run typecheck" },
      { "name": "lint", "run": "pnpm run lint", "changed": "pnpm exec eslint {files}", "staged": "pnpm exec eslint {files}", "paths": ["**/*.{js,jsx,ts,tsx}"] },
      { "name": "test", "run": "pnpm run test", "changed": "pnpm exec vitest related --run {files}" },
      { "name": "build", "run": "pnpm run build", "tier": "full" },
      { "name": "test:e2e", "run": "pnpm run test:e2e", "tier": "full" }
    ]
  },
  "stopHook": { "mode": "changed", "maxAttempts": 2 }
}
```

After a change to `branches`, `commit` or `e2e`, run `init` once more. It rewrites the rules in
`AGENTS.md` to match.

### Starting steps

| Preset | Steps from `package.json` scripts or tools | Browser rules |
|---|---|---|
| `nextjs` | `typecheck`, `lint`, `test`, `build`, `test:e2e` | on |
| `react-vite` | the same, where `build` is usually `vite build` | on, except `e2e.pageRoutes` |
| `node`, `library` | `typecheck`, `lint`, `test`, `build` | off |
| `react-native` | `typecheck`, `lint`, `test` | off |
| `flutter`, `dart`, `php`, `python` | from the tools each project lists, see [Language notes](#language-notes) | off |

`build` and `test:e2e` are full-tier. Steps are plain commands, judged by their exit code. Add your
own for project rules, like import boundaries, or a script that uses the app and then queries the
database.

### Workflow settings

| Key | Default | Effect |
|---|---|---|
| `packageManager` | `pnpm` | Used in messages and in the scripts `init` writes |
| `issuePattern` | ClickUp ids and custom ids | Regular expression for a task id: `CU-86abc123` or `KYS-42` |
| `issueRequired` | `true` | With `false`, branches and commits may leave the id out |
| `branches.base` | `development` | Where work branches start and end |
| `branches.protected` | `main`, `staging`, `development` | Only pull requests change these |
| `branches.types` | `feature`, `fix` | Allowed first part of a branch name. With `fix` in the list, `bugfix` is allowed as well |
| `commit.types` | the ten listed above | Allowed commit types |
| `commit.maxHeaderLength` | 72 | Longest first line of a message |
| `hooks` | `githooks` | `githooks`: git reads `.githooks` through `core.hooksPath`. `lefthook`: `init` creates `lefthook.yml` and gives up `core.hooksPath`, and `doctor` checks lefthook is active. `integrate`: husky or your own hook folder does the calling. `none`: no git hooks |
| `stopHook.mode` | `changed` | What runs when the agent wants to finish: `changed`, `fast`, `full`, or `off` to leave it to git hooks and CI |
| `stopHook.maxAttempts` | 2 | Consecutive failures that keep the agent working. After these it may stop, with a FAILED message |
| `review.independentVerdict` | `false`, but `init` writes `true` in new configs | Require a verdict, see [Independent verification](#independent-verification) |
| `review.keepVerdict` | test files, `harness.config.json`, `harness.baseline.json` | Globs for files that can change after a verdict without a new one |
| `pr.requireTestSteps` | `false` | `feat` and `fix` pull requests need a `## Test steps` section with numbered steps (`1. …`). The refusal names the feature recipes the branch changed |
| `related` | `[]` | Other repositories that consume this one's output, as `[{ "name": "web", "path": "../web" }]`. `blast-radius` looks for callers there |

### Verify settings

| Key | Default | Effect |
|---|---|---|
| `verify.steps` | from the preset | List of steps. Required: `name`, `run`. Optional: `tier: "full"` (older files write `"fast": false`), `paths` (globs that select the step in the changed and staged tiers), `changed` and `staged` (cheaper commands, with `{files}`), `expect: "tests"` |
| `verify.fullRunTriggers` | `[]` | Globs that turn `--changed` into a full run. Empty: the whole suite runs in CI |
| `verify.docsOnly` | `*.md`, `*.mdx`, `docs/**` | Files that need no step and keep an earlier pass valid |
| `verify.preCommit` | `true` | `true`: the staged tier. `false`: no verify, though the branch rules stay. `"changed"`: the changed tier, if the commit contains the entire working tree, with reuse, so it is nearly instant after a green Stop hook. A partial commit falls back to the staged tier and says so |
| `verify.prePush` | `false` | `true`: the changed tier runs on the pushed commit, with reuse. That commit must be checked out with a clean tree, or the push is refused. Tags on commits the remote has already are let through |
| `tests.filePattern` | test names in all supported languages | Which files hold tests, for counting and for finding skips |
| `coverage.changedLines` | `false` | New lines must run under the tests |
| `coverage.report` | `coverage/coverage-final.json` | The istanbul JSON your test step writes |

### Optional checks

| Key | Default | Effect |
|---|---|---|
| `checks.comments` | `true` | Judge comments on added lines |
| `checks.markers` | `"added"` | Where `TODO`, `FIXME`, `XXX` and `HACK` are refused: on added lines, or with `"all"` in the complete source. Open work goes in the tracker |
| `checks.retries` | `true` | Refuse retries in runners, tests, scripts and steps |
| `checks.maxLines` | `null` (off) | A number, or `{ "limit": 400, "ignore": [globs] }`. Counts code, so blank lines and pure comment lines are free |
| `checks.migrations` | `null` (off) | Glob or list of globs, such as `"src/db/migrations/*.sql"`. Order goes by the leading number if both file names have one |
| `checks.featureMap` | `true` | Check the index, the sections and the file names in the recipes. `false` also disables `featureMap.require` |
| `featureMap.require` | `false` | Recipes follow the code. On a `feat` or `fix` branch, touching a file named in a recipe means updating that recipe, and deleting the file counts as touching it. On any branch, a new or renamed file that matches `featureMap.screens` needs a recipe. Docs-only branches, and checkouts without a base branch, are exempt |
| `featureMap.screens` | `[]` | Globs for screens or routes: `["src/app/**/page.tsx"]` in Next.js, `["src/routes/*.ts"]` in an API |
| `featureMap.ignore` | `[]` | Changed files that never call for a recipe update, for example `["**/*.test.ts", "**/*.test.tsx", "test/**"]` |
| `featureMap.dir` | `.claude/skills/verify-app/features` | Folder of the recipes |
| `changelog.file` | `null` (off) | With `"CHANGELOG.md"`, `feat` and `fix` branches must add an entry in [Keep a Changelog](https://keepachangelog.com) style under `## [Unreleased]`, naming the task: `- Members in Perth see their own date (CU-86abc123)`, below `### Added` or `### Fixed`. Scopes and `!` are recognised, merge commits are not counted, and a missing file is a failure. CI takes the branch name from `GITHUB_HEAD_REF` |
| `ratchet` | `{}` (off) | `suppressions`, `coverage`, `budgets`, `duplication`, see [Figures that only improve](#figures-that-only-improve) |

### Browser test settings

| Key | Default | Effect |
|---|---|---|
| `e2e.requireScreenshots` | `false` | Specs and pull requests need screenshots |
| `e2e.specPattern` | specs in `e2e/`, and `*.e2e.*` files | What counts as an end-to-end spec |
| `e2e.screenshotPattern` | `.screenshot(`, `toHaveScreenshot(`, `checkPage(` | Code that counts as taking a screenshot. Add your own helper's name here |
| `e2e.screenshotDir` | `test-results/screenshots` | Folder suggested to the agent in docs and messages |
| `e2e.requireAxe` | `false` | Specs with a screenshot need an axe check |
| `e2e.axePattern` | `AxeBuilder`, `checkA11y`, `checkPage(` and two more | Code that counts as that check |
| `e2e.pageRoutes` | `false` | A spec must open every App Router page |
| `e2e.apiRoutesCommand` | `null` | Prints an OpenAPI document. A spec must call every path in it |
| `e2e.routeHelpers` | `[]` | Modules with address-building functions |
| `e2e.requireSpecUpdate` | `false` | Changes in `e2e.appPaths` need a spec change |
| `e2e.appPaths` | `[]` | Globs for the app code this applies to |

## Command reference

Scripts that `init` adds to `package.json`:

| Script | Same as | When to use it |
|---|---|---|
| `verify:staged` | `hiro-harness verify --staged` | You rarely type it. The `pre-commit` hook does |
| `verify:changed` | `hiro-harness verify --changed` | While working, and before a pull request |
| `verify` | `hiro-harness verify` | For the complete gate |
| `verify:fast` | `hiro-harness verify --fast` | For a quick look at the whole project |
| `pr` | `hiro-harness pr` | `--title "…" --body-file <file>` to open, `--update <number>` to refresh |
| `promote` | `hiro-harness promote` | To [move a release forward](#move-a-release-forward) |

The program itself. `hiro-harness --help` lists the commands, `hiro-harness <command> --help`
explains one, and `hiro-harness --version` prints the version.

| Command | Description |
|---|---|
| `hiro-harness install …` | Set a project up. Flags are under [Installer options](#installer-options) |
| `hiro-harness init [dir] [--dry-run] [--preset …] [--pm …] [--base …] [--hooks …]` | Create the files, or refresh those the harness owns |
| `hiro-harness doctor [--json]` | Find setup problems. Each comes with a fix |
| `hiro-harness verify [--changed\|--staged\|--fast] [--base REF] [--check] [--reuse]` | Run the gate. Add `--keep-going` to run every step after one has failed. `--base` picks another branch to compare with. `--check` is for CI: it changes no file and also inspects the baseline |
| `hiro-harness verify --allow-drop "<reason>"` | For people: accept fewer tests or a worse figure, on record. The guard refuses it from an agent |
| `hiro-harness pr --title T --body-file F [--draft] [--dry-run]` | Check everything, then call `gh pr create` |
| `hiro-harness pr --update <number>` | Refresh the proof with `gh pr edit` |
| `hiro-harness promote --from <branch> --to <branch> [--dry-run]` | Open a pull request between protected branches |
| `hiro-harness verdict show` | Print the stored verdict. Exits 1 if it does not cover the current code |
| `hiro-harness verdict section` | Print the pull request section for the stored verdict, for tools that open pull requests themselves |
| `hiro-harness verdict record --result PASS\|PASS+NOTES\|FAIL --report <file>` | For the `independent-verifier` agent. The report needs the sections Criteria, Old behavior, New behavior and Findings |
| `hiro-harness blast-radius [--base REF] [--json]` | List exports and routes the branch removed or changed, environment variables that came or went, and who still uses them, here and in `related` repositories. Also lists touched files for stored data, config and CI |
| `hiro-harness report [--days 30] [--json]` | Show recent refusals with repeats on top, reverts and fix-ups from git, files that were fixed several times, and rules that only a reviewer enforces |
| `hiro-harness audit [--lockfile F] [--severity high]` | Scan dependencies with `osv-scanner`. Details below |
| `hiro-harness bundle --dir D [--max-chunk KB] [--max-total KB]` | Limit gzipped JavaScript in a build folder. Details below |
| `hiro-harness check-pr` | For CI. Reads `PR_TITLE`, `PR_BODY`, `PR_HEAD_SHA`, `PR_HEAD_REF` and `PR_BASE_REF` |
| `hiro-harness setup` | Turn on the git hooks. Present for `prepare` scripts from old versions |
| `hiro-harness hook <name>` | Entry point for Claude Code: `session-start`, `user-prompt`, `stop`, `subagent-stop`, `bash-guard`, `edit-guard` |
| `hiro-harness git-hook <name>` | Entry point for git: `pre-commit`, `commit-msg`, `pre-push` |

**`audit`** fails on HIGH and CRITICAL advisories, and on advisories with no severity, because
malware reports have none. `--severity` accepts `moderate`, `high` or `critical`. You install
`osv-scanner` yourself, and it needs a network connection, so make this a `"tier": "full"` step. To
accept a finding for now, a person adds it to `osv-scanner.toml` with a reason and an `ignoreUntil`
date.

**`bundle`** needs at least one ceiling. `--max-chunk` is per file and `--max-total` is for all of
them, in KB after gzip. Place the step after your build.

## CI and branch protection

`init` creates `.github/workflows/verify.yml`. For pull requests to your protected branches, and
pushes on them, it:

1. checks out the full history, which test counts need (`fetch-depth: 0`)
2. installs Node, the package manager, any other language, and Playwright's browser for web apps
3. runs `check-pr`: branch name, target, title, exemption lists and the independent verdict
4. runs `verify --check`: the full gate, without writing the baseline
5. uploads screenshots and traces for web apps
6. reports one summary job, `gate`

In GitHub's settings, protect the branches and make `gate` a required check. Skip this, and a red
run is only information: the merge button still works. `gate` is red if verify failed, was skipped
or was cancelled.

If a branch makes `harness.baseline.json` more lenient, CI fails until a person adds the label
`harness-baseline-approved` to the pull request. Adding a label starts the workflow again. The label
does not help with the exemption lists for screenshots, axe and routes: `check-pr` always refuses
new entries there.

The file is yours to extend with services and variables. Leave the harness's own steps in it.

## When it refuses you

Messages say what to do next. This list explains the frequent ones.

**From the git hooks and guards**

| Message | Cause | Fix |
|---|---|---|
| `Branch "…" does not follow the pattern` | No task id, or another shape | `git switch -c feature/CU-86abc123-short-slug origin/development` |
| `"development" is a protected branch` | You committed or pushed directly | Move to a task branch and use a pull request |
| `… is not in the form <type>(<optional scope>): <summary>` | A commit message or title breaks the format | Write it like `fix(upload): accept files up to the limit`. Start the summary in lower case, unless its first word is a name from the code: `fix: FormatCallType drops the zone` |
| `hiro-harness is not installed in this checkout` | There is no `node_modules` here | Run your package manager's install |
| `Do not write the verify record by hand` | A command wrote to `<git-dir>/harness/last-*` | Let a passing verify create it |

**From verify**

| Message | Cause | Fix |
|---|---|---|
| `skipped tests: FAILED` | A test is skipped or focused without a reason | Repair it. A person can keep the skip with `// harness-allow: <reason>` |
| `retries: FAILED` | Something runs failed tests again | Delete the retry and find out why the test is unstable. Only a person may allow one, with `// harness-allow: <reason>` |
| `comments: FAILED` | You added a TODO, or a comment that silences a tool | Finish it or open a task. Write a test, or fix the type, in place of the ignore |
| `markers: FAILED` | `TODO`, `FIXME`, `XXX` or `HACK` anywhere, with `"all"` on | Do the work, or move the note to a task |
| `migrations: FAILED` | You changed a merged migration, or a new one is out of order | Create another migration. Update from the base first, then generate it |
| `screenshots: FAILED` | A spec takes no picture | Call `page.screenshot(…)` at the moment the criterion holds |
| `ratchet: FAILED` | There are fewer tests than on the base | Bring them back, or let a person run `--allow-drop "<reason>"` |
| `ratchet figures: FAILED` | More suppressions, casts, long functions or copies, or less coverage | Go to the listed lines and undo it. The exception is again `--allow-drop "<reason>"`, by a person |
| `max lines: FAILED` | A file passed the limit, or a long one got longer | Split it, or start a new file for the new code |
| `baseline: FAILED` | In CI: `harness.baseline.json` became more lenient | Restore it, or ask a person for the `harness-baseline-approved` label |
| `changed-line coverage: FAILED` | No test reached a line you added | Test that line |
| `the step ran no tests, so it proved nothing` | A step with `"expect": "tests"` found zero tests | Correct its command, or the file pattern of the runner |
| `audit: FAILED` | A serious or unrated advisory in a dependency | Upgrade. `pnpm why <package>`, `uv tree`, `composer why` or `dart pub deps` shows where it comes from |
| `bundle: FAILED` | The build's JavaScript is over a ceiling | Import less, or load the big part on demand |
| `another verify is running in this checkout (pid N)` | Two runs would overwrite each other's coverage | Try again when the first has ended |
| `note: the run itself changed files` | A step produced files git can see, so the pass was not stored | Ignore them in `.gitignore` |

**From the Stop hook**

| Message | Cause | Fix |
|---|---|---|
| `verify: FAILED (attempt 1/2)` | The agent wanted to finish and verify was red | Work from the output printed with it, then end the turn again |
| `verify: DID NOT RUN` | The package is missing, or a second verify was active | Install, or wait and verify again |

**From `pr`**

| Message | Cause | Fix |
|---|---|---|
| `No verify has passed this exact tree` | You edited code after the last green run, or used `--fast` | `pnpm run verify:changed`, then `pnpm run pr` |
| `has no evidence` | A ticked criterion does not say how it was tested | Add ` — <the steps, and what it left behind>` |

## Upgrading and health checks

### Upgrade

Ask for the new tag by name, then refresh the files:

```bash
npm install --save-dev github:HiroLabz/hiro-harness#vX.Y.Z      # npm
pnpm add -D github:HiroLabz/hiro-harness#vX.Y.Z                 # pnpm; add -w in a workspace
npx hiro-harness init                                           # or: pnpm exec hiro-harness init
npx hiro-harness doctor                                         # or: pnpm exec hiro-harness doctor
```

With npm, do not take a shortcut. If you edit the version in `package.json` and run `npm install`,
or run `npm update`, npm keeps the commit in your lockfile and you stay on the old version without
an error. Only the full command above moves it.

`init` rewrites the managed blocks, launchers, hook entries and skills. Your own files stay as they
are, so compare your workflow and settings with this guide after a bigger step. Commit the result
together with the lockfile.

**From 0.5 to 0.6.** Your `harness.config.json` is not rewritten, so the narrower `e2e.appPaths` and the
stricter `issuePattern` apply to new projects only. Copy them from this guide if you want them.
`init` adds the verifier's commands to `.claude/settings.json`: read that part of the diff.

### Clone or add a worktree

A new clone has the committed files but no package. Until you install:

- Git hooks stop each commit and push with the install command, if they are active. Git does not
  copy `core.hooksPath` to a clone. Claude Code sets it when a session starts, and for a person the
  `prepare` script does during the install. Before that, a clone used outside Claude Code has no
  active hooks. A new worktree shares the setting, so it is covered from the start.
- The Claude Code launcher tells the agent to install. It lets commands through, as the install is
  one of them, and it objects one time if the agent tries to finish with changed files.

`prepare` is an ordinary git command. It cannot break a production install or a Docker build where
the package or the `.git` folder is missing.

### Check the setup

`hiro-harness doctor` lists all problems at once and exits 1 if there is an error.

- **Errors:** the Node version, git, a missing package, an unreadable config, Yarn Plug'n'Play, git
  hooks that are off or broken, missing Claude Code entries, a step whose script does not exist, a
  missing base branch, Playwright or axe absent from a web app, and a missing `uv`, Poetry, Flutter,
  Dart or PHP when a step needs it.
- **Warnings:** `gh` not ready, no `packageManager` field (with pnpm), no CI workflow, a CI workflow
  that skips a protected branch or uses a moving Node version, scripts that Windows cannot run, and the
  settings under [Coding standards](#coding-standards).

Tools can read `--json`. The `harness-setup` skill does.

### See what keeps going wrong

The guards, git hooks, Stop hook and `pr` write each refusal to `<git-dir>/harness/decisions.tsv`.
This log stays on your machine. `hiro-harness report` merges identical ones and puts the frequent
ones under "Repeated". Something that appears there deserves a real check, and the `correct.md`
method helps to build it.

## Limits

**What the hooks cannot do**

- Only Claude Code has the Stop hook and the guards. Other agent tools meet the git hooks and CI.
- The bash guard catches mistakes, not a determined attacker. It understands shell syntax, but a
  script file, `node -e` or input piped to `sh` passes unseen. Git hooks and CI's baseline check
  remain behind it.
- The Stop hook gives up after `stopHook.maxAttempts` failures (2) without a message from you. The
  session then ends with FAILED on screen. This prevents an endless loop.
- On Windows, hooks need a POSIX shell such as Git Bash. The commands use `${CLAUDE_PROJECT_DIR:-.}`
  and the git hooks are `sh` scripts. npm and pnpm run `package.json` scripts in `cmd.exe`, which
  does not understand `./tool` or `NAME=value command`. Point them at Git Bash with
  `npm_config_script_shell`. `doctor` warns when a verify script needs it.
- `@axe-core/playwright` 4.14 needs Node 22.12. If your `engines.node` allows an older version, use
  `@axe-core/playwright@~4.13.0`. `doctor` suggests that version for you.

**What the checks cannot see**

- Whether a screenshot shows the right thing. Tools confirm it was taken and listed. The agent and
  the reviewer have to look.
- Whether a test still tests anything. Counting finds `it(`, `test(`, `def test…` and the forms of
  other languages, so a deleted test is noticed and a weaker assertion is not. `ratchet.coverage`
  helps only if some code no longer runs.
- Files git ignores, such as `.env*`, `node_modules` and databases. A stored pass does not know when
  they change. Only the Stop hook, `pr` and `--reuse` trust it. Your own `verify` and CI start over.
- Steps whose `paths` are too narrow. The changed tier may then miss a break until the full run in
  CI. Without `paths` and `changed`, a step is slower and safe.
- Native apps in a browser. For React Native, bring Maestro or Detox and add your own step.

**Where a tool sets the boundary**

- Dart, PHP and Python projects deeper than two folders are not found.
- Coverage checks read istanbul JSON, so they are for JavaScript and TypeScript. Function budgets
  and `bundle` are as well.
- `audit` looks for lockfiles in the root: npm, pnpm, Yarn, Bun, uv, Poetry, pip, Dart and Composer.
- Test names and counts are read from the standard output of vitest, jest, `node:test`, Playwright,
  pytest, `dart test`, `flutter test`, PHPUnit and Pest. For other runners you see the last 100
  lines, and you should not set `expect`.

**Things that may surprise you**

- `cond ? describe : describe.skip` is a skip. A person has to add the reason.
- Coverage figures only rise when somebody runs the fast or full tier locally and commits the file.
  CI compares but does not write.
- If two branches improve the same figure, `harness.baseline.json` conflicts. Take the better number
  and verify again.
- A project that already had a verify script, a Stop hook or a guard for pull requests now has both.
  `init` reports scripts with the same name.
- `init` writes plain JSON. If you use a formatter, run it once on `harness.config.json`,
  `harness.baseline.json` and `.claude/settings.json`.
- husky files get one extra line each. For an existing lefthook file or a custom hook folder, `init`
  prints what you should add and leaves the YAML to you.

**How far it has been tested**

CI sets up a sample project for every language and breaks it on purpose (`test/live/run.sh`). The
Python sample there runs plain `python3`. uv is in use in a real project, while Poetry has only been
through the test suite. Two parallel agents, each in a worktree, were tried in a live Claude Code
session: both were held to verify and committed, and their work was merged and verified again.

Not tried in real use yet:

- the skills and the independent verifier, inside a live Claude Code session
- agents that a Workflow starts
- `gh pr create` and `gh pr edit` against a real repository
- the installer's questions in a real terminal
- screenshots from an actual Playwright run

## Working on the harness itself

```bash
npm install        # typescript and jscpd: tests borrow them as a project's own tools
node --test        # creates scratch repositories and runs every hook in them
bash test/live/run.sh python      # one language, with its real tools
```

Users of the package get no runtime dependencies. The suite works offline, and the commits it makes
stay inside its temporary repositories. The live script does download each language's packages.

| To change | Look in |
|---|---|
| Commands and `--help` | `bin/hiro-harness.mjs` |
| Installation: detection, questions, adding the package | `src/install.mjs`, `src/lib/detect.mjs`, `src/lib/projects.mjs`, `src/lib/prompt.mjs` |
| Presets and generated files | `src/init.mjs`, `templates/` |
| Defaults of the settings | `src/lib/config.mjs` |
| Setup checks, package managers | `src/doctor.mjs`, `src/lib/preflight.mjs` |
| The gate and its tiers | `src/verify.mjs` |
| Branch and commit rules, shared by the hooks, `pr` and CI | `src/lib/rules.mjs` |
| Counting tests, skips, specs without screenshots | `src/lib/tests-scan.mjs` |
| Syntax of each language: tests, skips, comments | `src/lib/languages.mjs` |
| Changed files, added lines, globs | `src/lib/changes.mjs`, `src/lib/glob.mjs` |
| Comments, retries, coverage of new lines | `src/lib/comments.mjs`, `src/lib/retries.mjs`, `src/lib/coverage.mjs` |
| File length, code lines, migrations | `src/lib/size.mjs`, `src/lib/source.mjs`, `src/lib/migrations.mjs` |
| Tracked figures, and CI's look at the baseline | `src/lib/figures.mjs`, `src/lib/baseline.mjs` |
| Feature map, changelog, routes and specs | `src/lib/feature-map.mjs`, `src/lib/changelog.mjs`, `src/lib/e2e-coverage.mjs` |
| Names and counts from test output | `src/lib/failures.mjs` |
| Pull requests | `src/pr.mjs`, `src/promote.mjs`, `src/check-pr.mjs`, `src/lib/pr-check.mjs` |
| The independent verdict | `src/verdict.mjs`, `src/lib/verdict.mjs` |
| Blast radius, audit, bundle | `src/blast-radius.mjs`, `src/lib/blast.mjs`, `src/audit.mjs`, `src/bundle.mjs` |
| The refusal log | `src/report.mjs`, `src/lib/decisions.mjs` |
| Session start, prompt, Stop and SubagentStop | `src/hooks/stop-verify.mjs` |
| Guards for shell commands and edits, and the shell parser | `src/hooks/bash-guard.mjs`, `src/hooks/edit-guard.mjs`, `src/lib/shell.mjs` |
| Git hooks and turning them on | `src/hooks/git-hook.mjs`, `templates/githooks/shim.sh`, `src/setup.mjs`, `src/lib/hooks-path.mjs` |
| Fingerprints and the stored pass | `src/lib/git.mjs` |
| Skills | `templates/skills/` |

A new or changed rule needs a test in `test/`, and `support.mjs` there builds the scratch projects.
Text for the agent is in `templates/`. Projects receive it the next time they run `init`.
