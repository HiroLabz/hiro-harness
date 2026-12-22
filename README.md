# hiro-harness

[![CI](https://github.com/HiroLabz/hiro-harness/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/HiroLabz/hiro-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 20+](https://img.shields.io/badge/node-20%2B-339933?logo=nodedotjs&logoColor=white)](package.json)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![React Native](https://img.shields.io/badge/React_Native-20232A?logo=react&logoColor=white) ![Flutter](https://img.shields.io/badge/Flutter-02569B?logo=flutter&logoColor=white) ![Dart](https://img.shields.io/badge/Dart-0175C2?logo=dart&logoColor=white) ![PHP](https://img.shields.io/badge/PHP-777BB4?logo=php&logoColor=white) ![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)

**Makes an AI coding agent follow your workflow because tools check it, not because a document asks.**

![A person writes the task, an agent writes the code, verify decides, a second agent compares old and new behaviour, and the pull request opens with its proof](docs/images/flow.svg)

One command, `verify`, decides whether work is done. The agent can't finish, commit around it or
open a pull request without it, and an agent that did not write the change has to pass it first.

## Quick start

```bash
npx github:HiroLabz/hiro-harness install
```

Run it at the root of your repository. It detects the stack, asks what it can't detect, writes its
files and checks them. The repository is private: git needs read access to it on your machine
(`gh auth setup-git`, or an SSH key), and CI needs a `HARNESS_TOKEN` secret. Then:

```bash
npm run verify     # or pnpm, yarn, bun
```

## What it looks like

A failing check goes back to the agent with its output, and the work is not done:

![verify output: the test step failed, so verify failed](docs/images/verify-failed.svg)

![verify output: every step passed](docs/images/verify-passed.svg)

## Languages

| Language | Found by | What verify runs |
|---|---|---|
| TypeScript, JavaScript | `package.json` | Your typecheck, lint, test and build scripts; Playwright for web apps |
| React Native, Expo | `react-native` or `expo` | Typecheck, lint, test |
| Flutter, Dart | `pubspec.yaml` | `dart format`, `flutter analyze` or `dart analyze`, tests |
| PHP, Laravel | `composer.json` | Pint, PHP-CS-Fixer or PHPCS; PHPStan or Psalm; Pest or PHPUnit |
| Python | `pyproject.toml` or `requirements*.txt` | Ruff, ty or mypy, pytest, through uv, Poetry or `python3` |

Monorepos can mix them. Every push to `main` installs the harness into a real project for each
language, and checks that it passes, then catches a broken test, a broken type and a skipped test.

## What you get

| | |
|---|---|
| **One gate** | `verify` in three tiers: at each commit, on what a branch changed, and in full in CI |
| **Hooks** | Claude Code runs verify when it tries to finish, and so does every agent working in its own worktree. Guards refuse `--no-verify`, skipped tests and lowered baselines |
| **Independent verification** | A fresh agent runs the old and new code side by side and records PASS, PASS+NOTES or FAIL. `pr` refuses without a pass on that exact tree |
| **Engineering method** | 22 playbooks for planning, debugging and review, with their methods and principles, adapted from pstack |
| **Blast radius** | Every pull request names the one fact it is safe because of. `hiro-harness blast-radius` maps who still uses what the branch changed |
| **Feature map** | A recipe per feature for driving it in the running app, checked against the code |
| **Ratchets** | A branch may add tests, never lose them. Optional: suppressions, coverage, long functions and duplication may only improve |
| **Opt-in checks** | File length, migrations, changelog entries, test steps, dependency advisories and bundle size |
| **E2E kept current** | For web apps: every page and API path has a spec, with screenshots and axe checks |
| **CI** | A workflow with a `gate` check you can require. It is the authority |

## CI status

The badge above is live: red means the latest `main` run failed. In your project, require the
`gate` check on protected branches. It fails when verify fails, is skipped or is cancelled.

## Documentation

- [Guide](docs/guide.md): every command, setting, rule and limit
- [Independent verification](docs/guide.md#independent-verification)
- [Limits](docs/guide.md#limits)

## Contributing

Issues and pull requests are welcome. `npm install`, then `npm test` runs the suite. The tests need no network.
`bash test/live/run.sh <language>` runs one language for real, in a temporary folder.

## License and credits

MIT, see [LICENSE](LICENSE). The engineering method and independent verification are adapted from
[pstack](https://github.com/cursor/plugins/tree/main/pstack) by Lauren Tan and its
[Claude Code port](https://github.com/michael-denyer/pstack-claude) by Michael Denyer, both MIT. See the
[notices](templates/skills/engineering/NOTICE.md).
