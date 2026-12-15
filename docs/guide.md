# hiro-harness guide

The full reference. Start with the [README](../README.md). hiro-harness is a dev dependency that makes an AI coding agent follow the
team's workflow because tools check it, not because a document asks:

```
HUMAN            AGENT              MACHINE            EXIT 0
ClickUp task   ➜  code and tests  ➜  verify          ➜  PR with proof
                    ▲                  │ fail
                    └── reads failure ─┘
```

A person writes the issue and reads the result. The agent writes the code. One command,
`verify`, decides whether the work is done, and the agent can't finish, commit around it,
or open a pull request without it.

## Contents

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [The installer](#the-installer)
- [What init writes](#what-init-writes)
- [One issue, start to finish](#one-issue-start-to-finish)
- [Branches and commits](#branches-and-commits)
- [ClickUp task ids](#clickup-task-ids)
- [Languages](#languages)
- [Independent verification](#independent-verification)
- [Python services (uv)](#python-services-uv)
- [Browser proof: Playwright and screenshots](#browser-proof-playwright-and-screenshots)
- [Keeping the e2e suite current](#keeping-the-e2e-suite-current)
- [Coding standards](#coding-standards)
- [Claude Code skills](#claude-code-skills)
- [Commands](#commands)
- [Configuration](#configuration)
- [What is enforced, and by what](#what-is-enforced-and-by-what)
- [Fresh clones and upgrades](#fresh-clones-and-upgrades)
- [doctor and report](#doctor-and-report)
- [When something refuses you](#when-something-refuses-you)
- [What each project still has to do](#what-each-project-still-has-to-do)
- [Limits](#limits)
- [Working on the harness](#working-on-the-harness)

## What you get

| Piece | What it does |
|---|---|
| `install` | One command adds the harness to an app: it detects the stack, asks what it can't detect, adds the dependency, writes the files and checks them. Claude Code can finish the setup |
| `verify` | One command in three tiers: at every commit, on what a branch changed, and the full gate CI runs. Skipped tests, comments, screenshots, the test ratchet, optional changed-line coverage, then the project's own steps. Exit 0 is done |
| Stop hook | When Claude Code tries to finish, verify runs on what changed. A failure goes back to the agent with the output, and it keeps working |
| Guards | Claude Code is refused the shortcuts: `--no-verify`, a skipped test, a hand-edited baseline, a raw `gh pr create`, a branch outside the pattern |
| Git hooks | Committed shims in `.githooks/`. Branch names, commit messages and the staged tier of verify are checked for a person and for any agent tool |
| Independent verdict | An agent that did not write the change runs the base and the head side by side; `pr` refuses without its pass on that exact tree |
| `pr` | Opens the pull request only when verify passed the pushed tree, and attaches the proof |
| CI workflow | Runs the same verify, and checks the branch, the title and the test baseline. CI is the authority |
| `AGENTS.md` block | The workflow, written for the agent: six steps, branch and commit rules, testing standards, definition of done |
| E2E rules | Every page route and API path has a spec, app changes come with spec changes, and every screenshot comes with an axe check |
| Standards | `docs/agents/standards/`, one file per language found: HiroLabz's rules for code, which `AGENTS.md` points the agent at and `doctor` checks the settings of |
| Claude Code skills | `engineering` routes planning, debugging and review to 22 playbooks adapted from pstack; `harness-setup` finishes an install; `verify-app` proves a change in the running app with screenshots; `e2e-tests` keeps the Playwright suite complete and current; `maintain-docs` brings the docs back in line with the code |
| `doctor`, `report` | `doctor` lists every setup problem with its fix; `report` lists what the hooks refused, repeats first |

It works on a new project and on an existing one, monorepos included. See [Languages](#languages).

## Requirements

- Node 20 or later, and git.
- A package manager: pnpm, npm, yarn or bun.
- For pull requests: the GitHub CLI, signed in (`gh auth login`).
- For web apps: Playwright (`@playwright/test`).
- For each other language: its own tools, listed under [Languages](#languages).

The harness has no dependencies of its own.

## Quick start

From the app's root:

```bash
npx github:HiroLabz/hiro-harness install      # or: pnpm dlx github:HiroLabz/hiro-harness install
```

`install` asks a few questions (every one has a detected default: press Enter), adds the
harness as a dev dependency, writes its files, runs `doctor`, and then either hands over
to Claude Code to finish (`claude "/harness-setup"`) or leaves you `doctor`'s list. Then:

```bash
pnpm run verify:changed     # what this branch changed
pnpm run verify             # the full gate; fix what it reports until it exits 0
```

From a local checkout of this repository, run it by path; it installs itself as
`file:<checkout>`:

```bash
node ~/Developer/hirolabz/hiro-harness/bin/hiro-harness.mjs install
```

The repository is public: no token is needed, locally or in CI. A Dart, PHP or Python
repository gets a small private `package.json`, only to install and run the harness. A home
folder, or a plain folder that holds other repositories, is refused.

**New project.** Scaffold the app first (`create-next-app`, `npm create vite`,
`create-expo-app`, your server starter), then run `install`. It creates the git repository
if there is none.

**Existing project.** `init` keeps your `AGENTS.md`, `CLAUDE.md`, pull request template and
`.claude/settings.json` and adds to them. Husky and lefthook are detected and called, not
replaced. New rules judge only the lines a branch adds, so old code doesn't fail them;
expect the first full `verify` to report what the project doesn't yet prove (missing
scripts, Playwright).

Installing by hand works too: `pnpm add -D github:HiroLabz/hiro-harness#v0.4.0`, then
`pnpm exec hiro-harness init` (`-w` on the add in a pnpm workspace).

## The installer

```
hiro-harness install [dir] [--yes] [--dry-run] [--preset P] [--pm M] [--base B]
                      [--hooks H] [--package SPEC] [--issue CU-86abc123]
                      [--setup auto|claude] [--no-install]
```

| Question | Detected from | Choices |
|---|---|---|
| What kind of app is this? | The dependencies of the root and every workspace package | `nextjs`, `react-vite`, `node`, `react-native`, `library`, `flutter`, `dart`, `php`, `python` |
| Which package manager? | `packageManager` in `package.json`, else the lockfile | `pnpm`, `npm`, `yarn`, `bun` |
| Which base branch? | `development` if it exists, else the remote's default branch | Any branch |
| How are git hooks switched on? | `.husky/`, `lefthook.yml`, an existing `core.hooksPath` | `githooks` (`core.hooksPath .githooks`), `integrate` (call them from husky/lefthook), `none` |
| Who finishes the setup? | Whether `claude` is on the PATH | `claude` (launches the `harness-setup` skill), `auto` (you, from `doctor`'s list) |
| On a protected branch | The current branch | An issue id: `install` cuts `feature/<ID>-adopt-hiro-harness` before writing |

- **No terminal** (CI, a script, an agent): `install` prints the plan and exits 2. Add
  `--yes` to take it, or answer with the flags.
- **`--dry-run`** prints the plan and what `init` would write, and changes nothing.
- **The dependency** defaults to `github:HiroLabz/hiro-harness#v<version>`, or
  `file:<checkout>` when run from a local checkout. `--package` takes any other source: a
  tag, a tarball URL, a path. In a pnpm workspace it adds with `-w`.
- **Refused up front**, with the fix: no `package.json`, not at the repository root, and
  Yarn Plug'n'Play (every hook runs from `node_modules`; set `nodeLinker: node-modules`).
- `install` runs the **installed** copy's `init`, so what it writes always matches the
  version the app now depends on. It exits 0 once `init` succeeded; `doctor`'s findings are
  listed as next steps, not as an install failure.

**Setting up with Claude Code.** The `harness-setup` skill loops on
`hiro-harness doctor --json`: it adds the scripts the verify steps need (using tools the
project already has), sets up Playwright for a web app, fills the project sections of
`AGENTS.md` and `verify-app/app.md` from the code, tunes the changed-tier commands, and
runs `verify:changed` then `verify` until green. It stops and asks before adding CI
secrets, turning on branch protection, installing a new tool, or lowering any check.

## What init writes

No harness code is copied into the project beyond two small launchers. The hooks, verify
and the git hook rules run from `node_modules/hiro-harness`, so the project's linter never
sees them and an upgrade is a version bump.

| In the project | Owner |
|---|---|
| The block between the `hiro-harness` markers in `AGENTS.md` and `CLAUDE.md` | The harness. `init` replaces it; everything outside it is yours |
| The harness's hook entries in `.claude/settings.json` | The harness. `init` replaces them; other entries are kept |
| `.claude/harness-hook.mjs` | The harness. The launcher every Claude Code hook runs; it knows what to do when the package isn't installed |
| `.githooks/pre-commit`, `commit-msg`, `pre-push` | The harness. Shims that run the installed package, and refuse loudly when it isn't installed |
| `.claude/skills/harness-setup/`, `verify-app/`, `maintain-docs/` `SKILL.md` | The harness. `init` replaces them. A skill of the same name that the project wrote itself is kept |
| `.claude/skills/engineering/`, `.claude/agents/independent-verifier.md` | The harness. `init` replaces them, unless the project wrote its own of that name |
| `.claude/skills/verify-app/app.md` | The project. Created once: how this app is started, signed in to and inspected |
| `harness.config.json` | The project. Created once |
| `harness.baseline.json` | The project. Created once: the test drops a person recorded and the specs exempt from screenshots. Never the test counts |
| `.github/pull_request_template.md`, `.github/workflows/verify.yml`, `docs/agents/README.md` | The project. Created once, kept if they exist |
| `verify`, `verify:changed`, `verify:staged`, `verify:fast`, `pr`, `prepare` scripts in `package.json` | The project. Added only if missing |
| `git config core.hooksPath .githooks` | Set by `init`, and by `prepare` (`git config core.hooksPath .githooks \|\| exit 0`) on every install. With `--hooks integrate`, husky's hook files call the shims instead |

## One issue, start to finish

| Step | Who | What happens | What checks it |
|---|---|---|---|
| 1. Pick up | Person | Assign a ClickUp task | |
| 2. Check the spec | Agent | The issue needs an outcome, acceptance criteria that can be checked, and what's out of scope. If not, the agent stops and asks | `AGENTS.md` |
| 3. Plan | Agent, then person | Plan mode, on the issue's own branch and worktree. The person reads the plan before any code | Branch guard |
| 4. Implement | Agent | A failing test first, then the code | Types, lint, the guards |
| 5. Verify | Machine | `verify:changed` exits 0, and each criterion is shown in the running app | Stop hook, then CI's full gate |
| 6. PR and close | Agent, then a second agent | AI review, an independent verdict, then `pr`. Link the PR on the issue and add a one-line summary | `pr`, then CI |

What it looks like in a terminal:

```bash
git worktree add ../web-CU-86abc123 -b feature/CU-86abc123-add-login-form origin/development
# ... the agent plans, then writes a failing test and the code ...
pnpm run verify:changed       # while iterating; the Stop hook runs this too
pnpm run verify               # the full gate, before the PR if the change is wide
git add <the files you changed>
git commit -m "feat(auth): add login form"       # runs verify:staged; adds "Refs: CU-86abc123"
git push -u origin feature/CU-86abc123-add-login-form
pnpm run pr --title "feat(auth): add login form" --body-file pr-body.md
# after another push:
pnpm run pr --update 42
```

## Branches and commits

**Branches** are `<type>/<ISSUE-ID>-<short-slug>`, cut from `development` and merged back
into it by pull request:

```
feature/CU-86abc123-add-login-form
fix/CU-86abc124-crash-on-empty-upload
```

`main`, `staging` and `development` are protected: no direct commit, no direct push. The
first commit and the first push of a new repository are let through, so a project can be
started.

**Commits** follow Conventional Commits:

```
feat(auth): add password reset form

Members who forgot their password had to email support. The form sends
a reset link that expires after an hour.

Refs: CU-86abc123
```

| Rule | Detail |
|---|---|
| First line | `<type>(<optional scope>): <summary>`, at most 72 characters |
| Types | `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, `revert` |
| Summary | Lower case, an instruction ("add", not "Added"), no full stop |
| Body | After a blank line. Says why; the diff says what |
| Issue | `Refs: <ISSUE-ID>` is added from the branch name when the message doesn't name the issue |
| Breaking change | `!` before the colon, and a `BREAKING CHANGE:` line in the body |
| Pull request title | The same first-line rule: it becomes the squash commit |

Merge commits, reverts and `fixup!` commits are exempt. All of this is configurable.

## ClickUp task ids

Every branch, commit and pull request names the ClickUp task it does. Two forms are accepted:

| Form | Example | When |
|---|---|---|
| `CU-<task id>` | `CU-86abc123` | Always. The task id is the end of the task's URL (`app.clickup.com/t/86abc123`). `CU-` is the prefix ClickUp's GitHub integration looks for |
| A custom task id | `KYS-42` | When the ClickUp workspace has custom task ids switched on |

With the GitHub integration connected, ClickUp attaches the branch, its commits and the pull
request to the task by that id. The harness only checks the id is there; it does not call
ClickUp, so moving the task and adding the one-line summary stay the agent's last step
(`AGENTS.md`, step 6). Change `issuePattern` to accept other forms.

## Languages

| Language | Found by | What verify runs |
|---|---|---|
| TypeScript, JavaScript | `package.json` | Your typecheck, lint, test and build scripts; Playwright for web apps |
| React Native, Expo | `react-native` or `expo` | Typecheck, lint, test |
| Flutter, Dart | `pubspec.yaml` | `dart format`, `flutter analyze` or `dart analyze`, tests |
| PHP, Laravel | `composer.json` | Pint, PHP-CS-Fixer or PHPCS; PHPStan or Psalm; Pest or PHPUnit |
| Python | `pyproject.toml` or `requirements*.txt` | Ruff, ty or mypy, pytest, through uv, Poetry or `python3` |

Only tools the project already lists are run. Test counts, skipped tests and comments that
switch a check off are read in every language. When a React Native app has `.maestro/` or
`e2e/`, or a Flutter app has `integration_test/`, app changes need a change there too. Verify
does not run those on a device: add a step where CI has one.

## Independent verification

Adapted from pstack's Shipping playbook. Before a pull request, a fresh `independent-verifier`
agent gets the acceptance criteria, the base branch and the head. It runs both, compares the
old and new behaviour, and records PASS, PASS+NOTES or FAIL. `hiro-harness verdict show`
prints it.

- The verdict holds for that exact tree. Only docs may change after it.
- The bash guard lets only that subagent record one, and refuses it commits and pushes.
- `pr` refuses without a pass and puts the report in the body. CI checks that the section is
  visible, names a commit of the pull request with the head's code (only docs may differ), and
  says "only docs" only when that is true.
- On for new projects; in an older one set `"review": { "independentVerdict": true }`.

After a push: a fresh verdict, then `pr --update <number>`. CI reads the new body because the
workflow's `pull_request` types include `edited`. A workflow from before 0.3 needs that line
added, or a re-run keeps reading the old body.

The guard is a Claude Code hook, so a person or another tool can write the record by hand, and
CI can't tell who wrote the section. Read the report.

## Python services (uv)

A project can be a JavaScript app with a Python service beside it, such as a Next.js `web/`
and a FastAPI `api/`. `init` looks for a `pyproject.toml` with a `uv.lock` at the root and in
every top-level folder, and adds steps for the tools the `pyproject.toml` lists:

| Tool listed | Step | Full run | Changed and staged tiers |
|---|---|---|---|
| `ruff` | `api:lint` | `uv run --project api ruff check api` | `ruff check {files}`, on changed `api/**/*.py` |
| `ruff` | `api:format` | `uv run --project api ruff format --check api` | `ruff format --check {files}` |
| `ty` (else `mypy`) | `api:typecheck` | `uv run --directory api ty check` | When anything under `api/` changed |
| `pytest` | `api:test` | `uv run --directory api pytest` | When anything under `api/` changed |

The checks that read files read Python too:

- **Test files** are `test_*.py` and `*_test.py`. A test is a `def test…` (or `async def test…`)
  function or method, so the test ratchet counts pytest tests.
- **Skipped tests**: `@pytest.mark.skip`, `skipif`, `xfail`, `pytest.skip(…)`, `pytest.xfail(…)`
  and the `unittest` skip decorators need `# harness-allow: <reason>` on the line or the line
  above.
- **Comments**: `# TODO`, `FIXME`, `XXX`, `HACK`, and the comments that switch a check off
  (`# noqa`, `# type: ignore`, `# pragma: no cover`, `# pyright: ignore`, `# ty: ignore`) are
  refused on added lines, with the same `# harness-allow: <reason>` exception.
- `pyproject.toml`, `uv.lock`, `.python-version` and `conftest.py` are full-run triggers.

A Python project without a `uv.lock`, or with none of the tools, gets a note from `init` and no
steps. Add your own in `harness.config.json`. Changed-line coverage reads istanbul JSON only, so
it covers the JavaScript, not the Python.

## Browser proof: Playwright and screenshots

For a web app (the `nextjs` preset), anything a user can see must be proven in a browser.
A unit test alone doesn't count.

| Rule | What checks it |
|---|---|
| Every visible acceptance criterion has a Playwright test under `e2e/` | `AGENTS.md`, and the reviewer |
| The Playwright tests run as part of the gate | The `test:e2e` step of `verify` |
| Every Playwright spec captures a screenshot | `verify` fails and lists the specs that don't |
| The agent looks at each screenshot before ticking the criterion | `AGENTS.md` |
| The pull request lists the screenshots | `pr` refuses a body that lists none, or lists a file that isn't in the checkout |
| Reviewers can see them | CI uploads `test-results/` and `playwright-report/` as the `playwright` artifact |

In a spec:

```ts
import { expect, test } from '@playwright/test';

test('a member can ask for a reset link', async ({ page }) => {
  await page.goto('/reset');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('Check your inbox')).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/CU-86abc123/reset-link-sent.png', fullPage: true });
});
```

In the pull request body:

```markdown
## Screenshots

- `test-results/screenshots/CU-86abc123/reset-link-sent.png`: the confirmation after sending
```

Two recorded exceptions, both visible to the reviewer:

- A spec with nothing to show (it checks a JSON endpoint) carries
  `// harness-allow-no-screenshot: <reason>`.
- A pull request nobody can see in a browser (an API route, a migration) writes
  `Not applicable: <why>` under "Screenshots".

**Adopting it on a project that already has Playwright specs:** `init` lists every spec
that captures no screenshot under `screenshotExempt` in `harness.baseline.json`. Those are
left alone. Every new spec is held to the rule, a spec leaves the list for good once it
captures one, and CI fails a pull request that adds to the list.

Keep `test-results/` in `.gitignore` (Playwright's own setup adds it): the screenshots are
build output, kept by CI, not committed.

The rule is on for the `nextjs` preset and off for `node` and `react-native`, because
Playwright drives a browser, not a native app. Turn it on or off with
`e2e.requireScreenshots` in `harness.config.json`.

## Keeping the e2e suite current

A web app's Playwright suite is held to the app, so it can't fall behind. `init` switches
these on for the `nextjs` and `react-vite` presets:

| Rule | What verify does | The exception |
|---|---|---|
| Every page route has a spec | Lists each App Router `page.*` route no spec opens (`page.goto('/items')`) | Routes without a spec at adoption are listed in `routesExempt` in `harness.baseline.json`; the list only gets shorter |
| Every API path has a spec | Runs `e2e.apiRoutesCommand`, which prints the OpenAPI document (for FastAPI, `init` writes it from `[tool.fastapi] entrypoint`), and lists each path no spec calls | The same `routesExempt` list |
| App changes come with spec changes | Fails a branch that changes a file under `e2e.appPaths` (the web packages' `src/`, `app/`, `components/` and the Python services' code) and no spec | A person adds a commit with the trailer `E2E-Not-Needed: <reason>`. The bash guard refuses it from the agent, and the reviewer sees it in the history |
| Every screenshot comes with an axe check | Lists each spec that captures a screenshot and runs no `@axe-core/playwright` check | `// harness-allow-no-axe: <reason>` in the spec, or `axeExempt` at adoption |

Routes are matched from the strings in the specs: a literal path, or a template such as
`` `${API_URL}/items/${id}` ``, where `${…}` stands for any value. A dynamic segment (`[id]`,
`{item_id}`, `[...slug]`) matches any value.

An app that builds its URLs with route helpers names their modules in `e2e.routeHelpers`
(`["src/lib/routes.ts"]`). Verify imports each module with Node (22.18 or later reads
TypeScript; a `.js` or `.mjs` module works on any supported Node), calls every exported
function with a placeholder for each argument, and reads every exported path constant. It
then parses each spec with the project's own `typescript` package and counts a spec that
calls a helper in code (`page.goto(routes.items.detail(item.id))`) or reads a path
constant as a value (`page.goto(routes.home)`) as visiting that path. A helper named only in
an import, a comment, a string, a regular expression or JSX text, or referenced without being
called, does not count, and one reached through another name (`const r = routes.items`) is
not followed. A route the spec builds any other way doesn't count.

The `e2e-tests` skill is how the agent meets the rules: the layout (`e2e/fixtures.ts`,
`e2e/tests/<area>/<feature>.spec.ts`), role locators and web-first assertions, data made
through the API on an e2e database of its own, signing in once with `storageState`, the
`checkPage` fixture that takes the screenshot and runs axe in one call, production builds
and `--fail-on-flaky-tests` in CI, and how to debug a failure without retries. Its project
half, `.claude/skills/e2e-tests/e2e.md`, says how this project's e2e stack starts and what
data it has.

## Coding standards

`init` writes `docs/agents/standards/typescript.md`, and `python.md` when the project has a
Python service. They are created once and then belong to the project. `AGENTS.md` tells the
agent to read the one for the language it changes. They cover compiler and lint settings,
types, errors, module boundaries, Next.js App Router, FastAPI and SQLModel, tests and the
generated API client.

`doctor` warns when a project has drifted from the settings they ask for:

| Warning | Fix |
|---|---|
| A `tsconfig.json` without `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch` | Set them, then fix what the compiler reports |
| An ESLint config without type-checked rules | typescript-eslint `strictTypeChecked` with `projectService` |
| A `pyproject.toml` that runs Ruff on its default rules | The `[tool.ruff.lint] select` list from `python.md` |
| A pytest setup with no coverage floor | `pytest-cov` and `--cov-fail-under` in `addopts` |

The comments rule backs them up on added lines: no `eslint-disable`, `biome-ignore`,
`@ts-ignore`, `# noqa` or `# type: ignore` without a person's `harness-allow: <reason>`.

## Claude Code skills

`init` sets up project skills under `.claude/skills/`, so every Claude Code session in
the repository has them. Claude picks a skill up from its description, and a person can
call one by name: `/verify-app`, `/maintain-docs`.

| Skill | When it is used | What it does |
|---|---|---|
| `verify-app` | Before ticking an acceptance criterion, before saying a user-visible change is done, or when asked to run, screenshot or demo the app | Starts the app, drives the real entry point (Playwright for a web page, real requests for an API), captures before and after screenshots and a trace, and confirms what the action saved |
| `maintain-docs` | After a run of merges, before a handoff, or when a change alters behaviour a doc describes | Checks every claim in the living docs against the code (paths, scripts, environment variables, behaviour), fixes the docs with evidence, and files an issue where the code looks wrong |

Each skill has two halves:

- **`SKILL.md` is the harness's.** It holds the method and the proof standards, and `init`
  replaces it on every run, so the method improves with an upgrade.
- **`verify-app/app.md` is the project's.** It says how this app is started, who to sign
  in as, how to read what an action saved, and which features have a recipe under
  `features/`. `init` creates it once with headings to fill in. The skill tells the agent
  to fill gaps as it learns them, so it gets better with use.

If the project already has a skill with one of these names, `init` keeps it and says so.

`verify-app` and the screenshot rule work together: the skill is how the agent produces
the Playwright spec and the screenshots, and `verify` and `pr` are what check they exist.

## Commands

Projects use the scripts `init` adds. With npm, put `--` before a script's own options.

| Script | Runs | Use |
|---|---|---|
| `pnpm run verify:staged` | `hiro-harness verify --staged` | What the next commit carries. The pre-commit hook runs it |
| `pnpm run verify:changed` | `hiro-harness verify --changed` | What this branch changed since its base. The Stop hook runs it, and it counts for a pull request |
| `pnpm run verify` | `hiro-harness verify` | The full gate. CI runs it |
| `pnpm run verify:fast` | `hiro-harness verify --fast` | The full gate minus the full-tier steps. Never counts for a pull request |
| `pnpm run pr --title "…" --body-file <file>` | `hiro-harness pr` | Open the pull request. `--dry-run` prints the final body, `--draft` opens a draft |
| `pnpm run pr --update <number>` | `hiro-harness pr --update` | After a push: replace the PR's Verification section with the proof for the new head |

The full CLI (`hiro-harness --help`, `hiro-harness <command> --help`):

| Command | What it does |
|---|---|
| `hiro-harness install …` | Add the harness to an app (see [The installer](#the-installer)) |
| `hiro-harness init [dir] [--dry-run] [--preset …] [--pm …] [--base …] [--hooks …]` | Write the project files, or refresh them after an upgrade |
| `hiro-harness doctor [--json]` | Check the harness works in this checkout: every problem, with its fix |
| `hiro-harness verify [--changed [--base REF]\|--staged\|--fast] [--check]` | The gate. `--check` is what CI runs: it never writes the baseline |
| `hiro-harness verify --allow-drop "<reason>"` | A person recording that this branch removes tests, and why. Agents are refused |
| `hiro-harness pr …` | Check, then `gh pr create` (or `gh pr edit` with `--update`) with the Verification section |
| `hiro-harness promote --from <branch> --to <branch> [--dry-run]` | Open the pull request that promotes one protected branch to the next, once CI's `gate` passed on it. It never merges |
| `hiro-harness check-pr` | CI's check of a pull request (`PR_TITLE`, `PR_BODY`, `PR_HEAD_SHA`, `PR_HEAD_REF`, `PR_BASE_REF`) |
| `hiro-harness report [--days 30]` | What the hooks refused in this checkout, repeats first |
| `hiro-harness setup` | Switch the git hooks on. Older `prepare` scripts call it |
| `hiro-harness hook <name>` | A Claude Code hook: `session-start`, `user-prompt`, `stop`, `bash-guard`, `edit-guard` |
| `hiro-harness git-hook <name>` | A git hook: `pre-commit`, `commit-msg`, `pre-push` |

### What verify runs, in order

1. **Skipped tests.** No `.skip`, `.only`, `.todo`, `xit` or `fit` without
   `// harness-allow: <reason>` on the line or the line above.
2. **Comments**, on the lines the branch added since its base: no `TODO`, `FIXME`, `XXX`
   or `HACK`, and no `istanbul ignore`, `c8 ignore`, `v8 ignore` or `@ts-ignore`.
3. **Screenshots.** With `e2e.requireScreenshots` on, every Playwright spec captures one.
4. **The test ratchet.** Test files and test cases are never below the counts where this
   branch left its base, measured from git, so nothing is committed for it. Removing tests
   needs a person's `--allow-drop "<reason>"`, recorded in `harness.baseline.json`.
5. **The project's steps**, from `harness.config.json`, stopping at the first failure.
6. **Changed-line coverage**, when `coverage.changedLines` is on: every statement and
   branch the branch added ran under the tests.

The tiers differ in the steps:

| Tier | Steps | Counts for a PR |
|---|---|---|
| `--staged` | Only steps with a `staged` command, given the staged files. Checks 1 and 2 on the staged copies | No |
| `--changed` | Every step except `"tier": "full"`, and only those whose `paths` match a changed file. A step's `changed` command gets the files as `{files}`. A `fullRunTriggers` file makes it a full run; only `docsOnly` files runs no step | Yes |
| full | Every step | Yes |

A green run records the exact tree it passed, per tier. The Stop hook and `pr` read that
record, so "verify passed" always means "passed this exact code"; an edit to docs alone
keeps the pass.

## Configuration

`harness.config.json`, at the project root:

```jsonc
{
  "preset": "nextjs",
  "packageManager": "pnpm",
  "issuePattern": "CU-[a-z0-9]*[0-9][a-z0-9]*|[A-Z][A-Z0-9]*-[0-9]+",
  "branches": {
    "base": "development",
    "protected": ["main", "staging", "development"],
    "types": ["feature", "fix"]
  },
  "commit": {
    "types": ["feat", "fix", "refactor", "perf", "test", "docs", "build", "ci", "chore", "revert"],
    "maxHeaderLength": 72
  },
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
    "appPaths": ["web/src/**", "web/app/**", "web/components/**", "api/**/*.py"]
  },
  "verify": {
    "steps": [
      { "name": "typecheck", "run": "pnpm run typecheck" },
      { "name": "lint", "run": "pnpm run lint", "changed": "pnpm exec eslint {files}", "staged": "pnpm exec eslint {files}", "paths": ["**/*.{js,jsx,ts,tsx}"] },
      { "name": "test", "run": "pnpm run test", "changed": "pnpm exec vitest related --run {files}" },
      { "name": "build", "run": "pnpm run build", "tier": "full" },
      { "name": "test:e2e", "run": "pnpm run test:e2e", "tier": "full" }
    ]
  },
  "hooks": "githooks",
  "stopHook": { "mode": "changed", "maxAttempts": 2 }
}
```

| Key | Meaning |
|---|---|
| `issuePattern` | What a task id looks like. The default takes a ClickUp id (`CU-86abc123`) or a custom task id (`KYS-42`) |
| `branches.base` | The branch issue branches are cut from and merged into |
| `branches.protected` | Branches that change by pull request only |
| `branches.types` | The allowed prefixes: `feature/`, `fix/` |
| `commit.types`, `commit.maxHeaderLength` | The commit convention |
| `e2e.requireScreenshots` | The browser proof rule, on or off |
| `e2e.specPattern` | Which files are Playwright specs |
| `e2e.screenshotPattern` | What counts as capturing a screenshot. Extend it if a shared helper takes them |
| `e2e.screenshotDir` | Where the docs and messages tell the agent to save them |
| `e2e.requireAxe`, `e2e.axePattern` | Every spec that captures a screenshot runs an axe check, and what counts as one |
| `e2e.pageRoutes` | Every Next.js App Router page route is opened by a spec |
| `e2e.apiRoutesCommand` | A command printing the API's OpenAPI document; every path in it is called by a spec |
| `e2e.routeHelpers` | Modules exporting the app's route helpers; a spec that opens a page through one counts as visiting it |
| `e2e.requireSpecUpdate`, `e2e.appPaths` | A branch that changes these files changes a spec too, unless a person waives it |
| `tests.filePattern` | Which files the ratchet and the skip check read |
| `verify.steps` | The project's checks. Each is a `name` and a `run` command, and optionally: `tier: "full"` (CI and full runs only; the old `"fast": false` means the same), `paths` (globs: the step runs in the changed tier only when a changed file matches), `changed` and `staged` (cheaper commands for those tiers, with `{files}`) |
| `verify.fullRunTriggers` | Globs whose change makes `--changed` a full run. Default: lockfiles, `package.json`, `tsconfig*.json`, `*.config.*`, `.env*`, `harness.config.json`, `.nvmrc` |
| `verify.docsOnly` | Globs that never need a step: `*.md`, `*.mdx`, `docs/**` |
| `verify.preCommit` | `false` stops the pre-commit hook running `verify --staged` |
| `checks.comments` | `false` turns the comments rule off |
| `coverage.changedLines`, `coverage.report` | Changed-line coverage, off by default, and where the test steps write the istanbul JSON (`coverage/coverage-final.json`) |
| `hooks` | `githooks`, `integrate` or `none`: how the git hooks are switched on |
| `stopHook.mode` | `changed` (default) runs `verify --changed` when the agent finishes; `full` the whole gate; `fast` `verify --fast`; `off` nothing (the git hooks and CI still hold) |
| `stopHook.maxAttempts` | How many failures in a row block the agent before it is allowed to stop |

Presets set the starting steps:

| Preset | Steps | Screenshots |
|---|---|---|
| `nextjs` | `typecheck`, `lint`, `test`, `build`, `test:e2e` | Required |
| `react-vite` | `typecheck`, `lint`, `test`, `build` (`vite build`), `test:e2e` | Required |
| `library` | `typecheck`, `lint`, `test`, `build` | Off |
| `node` | `typecheck`, `lint`, `test`, `build` | Off |
| `react-native` | `typecheck`, `lint`, `test` | Off |

Add a step for anything the project must prove: an import-boundary check, a migration
check, a script that drives the app and reads the database. A step is any command that
exits 0 or doesn't. After changing `branches`, `commit` or `e2e`, run `init` again so
`AGENTS.md` says the same.

## What is enforced, and by what

The Claude Code hooks are the early warning on a developer's machine. The git hooks hold
for any tool. CI is the authority.

| Rule | Claude Code hook | Git hook | CI |
|---|---|---|---|
| Work starts from a ClickUp task | Branch names need the id | `pre-commit`, `commit-msg` | Branch name |
| Branch is `feature/CU-86abc123-slug` or `fix/CU-86abc123-slug` | Refuses creating any other | `pre-commit`, `pre-push` | `check-pr` |
| No commit or push to a protected branch | Warns at session start | `pre-commit`, `pre-push` | Branch protection (you set it) |
| Commit messages follow the convention | | `commit-msg` | Pull request title |
| Done means verify exits 0 | Stop hook (changed tier) | `pre-commit` (staged tier) | `verify --check` (full) |
| No skipped test without a reason | Refuses the edit | `pre-commit` | verify |
| No TODO or check-off comment on an added line | | `pre-commit` | verify |
| Tests never go down | Refuses a hand-edited baseline and `--allow-drop` | | verify, against the merge base |
| Playwright specs capture screenshots | | | verify |
| No skipping the hooks | Refuses `--no-verify` (also inside `bash -c` and `eval`) and changes to `core.hooksPath` | | |
| A pull request carries its proof | Refuses `gh pr create` | | |
| Every route has an e2e spec; every screenshot has an axe check | | | verify |
| App changes come with e2e spec changes | Refuses an `E2E-Not-Needed:` commit | | verify, against the merge base |

Every refusal is logged; `hiro-harness report` shows the repeats. `pr` refuses unless all
of these hold: a full or changed verify passed the exact tree; the tree is
committed and pushed; the branch and title follow the rules; the base is the configured
one; the body names the issue; every acceptance criterion is ticked with its evidence (`- [x] <criterion> — <how it was checked>`); "AI review" is filled
in; and, for a web app, "Screenshots" lists an image that exists.

## Fresh clones and upgrades

**A fresh clone or a new worktree** has no `node_modules`, so there is no harness to run
yet. The committed files handle that:

- in a new worktree, or once the hooks are switched on, the git hook shims refuse a commit
  or a push with the install command, instead of git silently running no hooks;
- the Claude Code launcher switches the shims on at session start (`core.hooksPath` is
  local config, which a clone doesn't carry), tells the agent to install the dependencies,
  lets the guards through (the install is one of them), and refuses once to end a turn that
  leaves changed files unverified. A person's fresh clone, outside Claude Code, has no git
  hooks until the install runs `prepare`;
- the `prepare` script switches the git hooks on during the install. It is plain git, so a
  production install or a Docker build without the package, or without `.git`, still
  passes.

**Upgrading:**

```bash
pnpm update hiro-harness
pnpm exec hiro-harness init      # refreshes the blocks, the launchers and the hook entries
pnpm exec hiro-harness doctor
```

## doctor and report

`hiro-harness doctor` checks, in one pass: Node and git, the package in `node_modules`,
the config, the git hooks (path and shims), the Claude Code hook entries, that every verify
step's script exists, the base branch, Playwright for a web app, Yarn Plug'n'Play, and as
warnings `gh`, the `packageManager` field and the CI workflow. With Python steps it also checks
that `uv` is installed. Each failure prints its fix.
`--json` is for tools; the `harness-setup` skill reads it.

`hiro-harness report` reads `<git-dir>/harness/decisions.tsv`, where every refusal from
the guards, the git hooks, the Stop hook and `pr` is logged, and groups the same mistake
together. A mistake listed under "Repeated" is the cue to add a check (`AGENTS.md`, "Same
mistake twice? Add a check").

## When something refuses you

Every refusal names what to do. The common ones:

| Message | Meaning | Do this |
|---|---|---|
| `Branch "…" does not follow the pattern` | The name has no issue id or the wrong shape | `git switch -c feature/CU-86abc123-short-slug origin/development` |
| `"development" is a protected branch` | A commit or push straight to it | Work on the issue's branch and open a pull request |
| `… is not in the form <type>(<optional scope>): <summary>` | The commit message or PR title | Rewrite the first line: `fix(upload): accept files up to the limit` |
| `skipped tests: FAILED` | A `.skip` or `.only` with no reason | Make the test pass, or have a person add `// harness-allow: <reason>` |
| `screenshots: FAILED` | A Playwright spec captures nothing | Add `page.screenshot(…)` where the criterion is met |
| `ratchet: FAILED` | This branch has fewer tests than its base | Restore them. Only a person records a drop, with `--allow-drop "<reason>"` |
| `comments: FAILED` | An added line has a TODO or switches a check off | Finish the work or file the issue; write the test instead of the ignore |
| `changed-line coverage: FAILED` | An added line never ran under the tests | Write the test that runs it |
| `has no evidence` | A ticked acceptance criterion says nothing about how it was checked | Add ` — <the steps, and what it left behind>` |
| `hiro-harness is not installed in this checkout` | A commit in a checkout without `node_modules` | Install the dependencies |
| `verify: FAILED (attempt 1/2)` | The Stop hook ran verify and it failed | Read the output below it, fix the cause, finish again |
| `verify: DID NOT RUN` | Dependencies aren't installed, or another verify is running | Install the dependencies, or wait |
| `No verify has passed this exact tree` | Something other than docs changed since the last green run, or only `--fast` ran | `pnpm run verify:changed`, then `pnpm run pr` again |
| `note: the run itself changed files` | A step wrote files git doesn't ignore, so the pass wasn't recorded | Add the build output to `.gitignore` |

A person can still use `--no-verify` in their own terminal. That is deliberate: CI is what
nobody can skip.

## What each project still has to do

- **Fill in `AGENTS.md`.** The harness writes the workflow. The project writes what it is,
  its layout, and the conventions that look like bugs but aren't. Add area docs under
  `docs/agents/` as traps turn up (`docs/agents/README.md` says how).
- **Protect the branches in GitHub** and require the `gate` check. Without that, CI
  reports a red run but can't stop the merge. `gate` fails when verify fails, is skipped or
  is cancelled.
- **CI access:** nothing to do for the public repository. A private fork needs a `HARNESS_TOKEN`
  secret that can read it.
- **Give CI what the tests need:** a database, environment variables. The workflow is a
  starting point.
- **Add checks when a mistake repeats.** In this order: a type, a lint or boundary rule, a
  hook, a ratchet, and only then a line in `AGENTS.md`.

## Limits

- The Claude Code hooks run only inside Claude Code. Another agent tool gets the git hooks
  and CI, not the Stop hook.
- The screenshot rule checks that each spec captures one and that the pull request lists
  one that exists. It can't check that the screenshot shows the right thing: that is the
  agent's rule to look, and the reviewer's job.
- The Playwright rule is for web apps. A React Native app needs its own app check
  (Maestro, Detox) added as a verify step.
- The test ratchet counts `it(` and `test(`, and `def test…` in Python. It catches deleted
  tests, not weakened assertions: those are a review rule in `AGENTS.md`.
- Dart, PHP and Python projects are found at the root or up to two folders down.
- A skip that depends on the environment (`cond ? describe : describe.skip`) counts as a
  skip until a person records why.
- The Stop hook blocks at most twice in a row with nobody typing. A third failure is
  reported as FAILED and the session is allowed to stop, so it can't loop forever.
- A project that already has its own verify script, Stop hook or pull request guard ends
  up with two. `init` says which scripts clash.
- A project with a formatter should run it once over `harness.config.json`,
  `harness.baseline.json` and `.claude/settings.json`, which `init` writes as plain JSON.
- A repository that uses husky gets one line appended to each hook file. lefthook and other
  hook folders get the lines to add printed: `init` doesn't edit YAML.
- The changed tier is only as precise as the steps' `paths` and `changed` commands. A step
  without them runs in full, which is slower but never wrong; a too-narrow `paths` can miss
  a break, which the full gate in CI catches.
- Settings hook commands use `${CLAUDE_PROJECT_DIR:-.}`, so on Windows Claude Code needs a
  POSIX shell for hooks (Git Bash). The git hook shims are `sh` scripts for the same
  reason.

CI installs the harness into a real sample project for each language (`test/live/run.sh`). uv is
used in a real project; Poetry is covered by tests only.

Not exercised yet: the independent verifier, the hooks and the skills inside a live Claude Code session, the CI
workflow on GitHub, installing from a GitHub URL (only `file:` paths were tried), a real
`gh pr create` or `gh pr edit`, the interactive prompts in a real terminal, and a real
Playwright run producing the screenshots.

## Working on the harness

```bash
node --test        # puts the package into scratch repositories and drives every hook
```

The tests need no network and no dependencies. They make commits, but only inside
temporary repositories they create.

| Path | What it is |
|---|---|
| `bin/hiro-harness.mjs` | The CLI entry point |
| `src/install.mjs` | The installer: detect, ask, add the dependency, then the installed `init` and `doctor` |
| `src/init.mjs` | What `init` writes into a project, and the presets |
| `src/doctor.mjs`, `src/lib/preflight.mjs` | The setup checks, and the package managers |
| `src/report.mjs`, `src/lib/decisions.mjs` | The decision log and its report |
| `src/verify.mjs` | The gate, in its three tiers |
| `src/lib/changes.mjs`, `src/lib/glob.mjs` | What changed since the base, staged files, added lines; path globs |
| `src/lib/comments.mjs`, `src/lib/coverage.mjs` | The comments rule and changed-line coverage |
| `src/lib/detect.mjs`, `src/lib/prompt.mjs` | Stack, workspace, base branch and hook-manager detection; terminal questions |
| `src/pr.mjs`, `src/promote.mjs`, `src/check-pr.mjs` | The pull request commands, and CI's check of one |
| `src/setup.mjs`, `src/lib/hooks-path.mjs` | Switch the git hooks on |
| `src/hooks/stop-verify.mjs` | The session-start, user-prompt and Stop hooks |
| `src/hooks/bash-guard.mjs`, `src/hooks/edit-guard.mjs` | The guards on shell commands and file edits |
| `src/hooks/git-hook.mjs`, `templates/githooks/shim.sh` | The git hook rules, and the shim `init` commits to `.githooks/` |
| `src/lib/rules.mjs` | The branch and commit rules. Every hook, `pr` and CI read this one file |
| `src/lib/tests-scan.mjs` | Test counts, skipped tests, specs without screenshots |
| `src/lib/shell.mjs` | Reads a shell command the way the shell runs it, so a quoted mention is never a command |
| `src/lib/git.mjs` | The tree fingerprint and the record of the last pass |
| `templates/` | The `AGENTS.md` and `CLAUDE.md` blocks, the browser rule, the PR template, the CI workflow, the Claude Code hook launcher |
| `templates/skills/` | The Claude Code skills `init` sets up |

To change a rule, change it in `src/lib/rules.mjs` or `src/lib/tests-scan.mjs` and add a
test in `test/` (`support.mjs` has the scratch-project helpers). To change what the agent is told, edit `templates/`;
projects pick it up on their next `init`.
