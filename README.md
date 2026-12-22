# hiro-harness

[![CI](https://github.com/HiroLabz/hiro-harness/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/HiroLabz/hiro-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

AI coding agents say "done" when they believe it. hiro-harness makes them show it. It connects your
project's own tests, types, lint and build to Claude Code, git and GitHub, so broken work is sent
back to the agent before it reaches you.

![A person writes the task, an agent writes the code, verify decides, a second agent compares old and new behaviour, and the pull request opens with its proof](docs/images/flow.svg)

## Add it to a project

You need Node 20 or newer. From the root of the repository:

```bash
npx github:HiroLabz/hiro-harness install
```

The installer works out your stack, asks about anything it is unsure of, and ends with a health
check. Then run the gate once yourself, and commit the new files when it is green:

```bash
npm run verify
```

A first run on an older project is often red, because a script such as `typecheck` is missing. The
output names what to add.

## What changes for your agent

| When the agent… | hiro-harness… |
|---|---|
| ends its turn | runs the checks for the files it touched. If they fail, the agent gets the output and keeps working |
| commits or pushes | checks the branch name, the message and the staged files, and refuses `--no-verify` |
| skips a test, adds a retry or deletes a test | refuses, unless a person has written down why |
| wants to open a pull request | needs a green run on that exact code, and a pass from a second agent that tried the old and new versions side by side |
| works next to other agents | checks each git worktree by itself, then checks again after the merge |

CI repeats the whole gate from a clean checkout. Make its `gate` job a required check in GitHub, and
nothing merges without it, whoever or whatever wrote the code.

This is what the agent gets back when a test breaks:

![verify output: the test step failed, so verify failed](docs/images/verify-failed.svg)

## Which projects it fits

It reads your repository and runs the tools it finds there. One repository can mix several of these:

- **TypeScript and JavaScript:** your `typecheck`, `lint`, `test` and `build` scripts. Web apps also
  get rules for Playwright tests, screenshots and accessibility checks.
- **React Native and Expo:** the same scripts, plus your Maestro or Detox flows.
- **Flutter and Dart:** format, analyze and test.
- **PHP and Laravel:** Pint, PHP-CS-Fixer or PHPCS, then PHPStan or Psalm, then Pest or PHPUnit.
- **Python:** Ruff, ty or mypy, and pytest, through uv, Poetry or plain `python3`.

Each push to `main` here installs the harness in a small project per language, breaks a test and a
type on purpose, and confirms that both are caught.

## Everyday commands

| Command | Use it to |
|---|---|
| `npm run verify:changed` | check only what your branch changed, while you work |
| `npm run verify` | run everything |
| `npx hiro-harness verify --keep-going` | see every failing step in one run |
| `npx hiro-harness blast-radius` | list who still uses what your branch removed or changed |
| `npm run pr -- --title "…" --body-file body.md` | open a pull request with its proof attached |
| `npx hiro-harness doctor` | find out why something is not working, with the fix |
| `npx hiro-harness report` | see which rules agents keep running into |

The settings live in `harness.config.json`. File length, database migrations, changelog lines,
coverage of new lines, bundle size and known vulnerabilities are extra checks you can switch on
there.

## Before you rely on it

- The hooks that stop an agent mid-session exist only in Claude Code. Other agents still meet the
  git hooks and CI.
- The default workflow expects a ClickUp task id in branch names. You can change the pattern, or set
  `issueRequired` to `false`.
- It proves that your checks passed. If the tests are weak, a green run says little.

The guide has the complete list of [limits](docs/guide.md#limits).

## Learn more

- [Guide](docs/guide.md): setup, every command and setting, and what to do when it refuses you
- [How the second agent checks a change](docs/guide.md#independent-verification)
- [Upgrade to a new version](docs/guide.md#upgrade)

## Contribute

Open an issue with the command you ran and what it printed. For a change, run `npm install` and
`npm test`. The tests create throwaway repositories and use no network. To try one language with its
real tools, run `bash test/live/run.sh python`.

## Credits

Released under the [MIT license](LICENSE). The planning and debugging playbooks, and the idea of a
second agent as verifier, come from [pstack](https://github.com/cursor/plugins/tree/main/pstack) by
Lauren Tan and its [Claude Code port](https://github.com/michael-denyer/pstack-claude) by Michael
Denyer, both MIT. Details are in the [notices](templates/skills/engineering/NOTICE.md).
