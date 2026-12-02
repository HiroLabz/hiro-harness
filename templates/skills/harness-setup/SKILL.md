---
name: harness-setup
description: Finish setting hiro-harness up in this repository after `hiro-harness install` or `init`. Fills the project sections of AGENTS.md and the verify-app notes from the code, adds the package.json scripts the verify steps need, sets up Playwright for a web app, tunes the changed-tier commands, and runs verify until it is green. Use right after installing the harness, when `hiro-harness doctor` reports problems, or when asked to set up, finish, repair or adopt the harness.
---

<!-- hiro-harness:managed ({{VERSION}}). `hiro-harness init` replaces this file. -->

# Finish the harness setup

`install` and `init` wrote the harness's files. What they can't write is what only this
codebase knows: how its checks are run, what it is, and how to start it. This skill fills
that in, then proves it with a green verify. It changes setup and docs, never product
behaviour.

## The loop

Run `{{EXEC}} hiro-harness doctor --json` first, and again after each fix. Its `checks`
list is the to-do list: every entry with `"ok": false` and `"level": "error"` has a `fix`.
Work through them in this order, then go on to the steps below.

1. **Missing scripts** (`scripts`). For each script a verify step runs, add the usual
   command for this stack to package.json, using the tools already in the project: read the
   devDependencies and config files (tsconfig, eslint/biome config, vitest/jest config)
   before choosing. If the project has no linter or no test runner at all, don't install
   one silently: add the step's script only if the tool is already a dependency, and
   otherwise list it under "Ask" in your report.
2. **Playwright** (`playwright`), for a web app: run Playwright's own setup, keep specs
   under `e2e/`, make sure `test-results/` is in `.gitignore`, and set `webServer` in
   `playwright.config` to start this app. Write one smoke spec for the home page that
   captures a screenshot under `{{SCREENSHOT_DIR}}/`.
3. **Base branch** (`base-branch`): if it doesn't exist, say so in your report. Creating
   and pushing a protected branch is a person's call.
4. **Anything else** doctor reports: apply its `fix`.

## Fill in what only the code knows

- **AGENTS.md**, the sections outside the managed block: what this project is, the
  layout (top-level folders and what lives in each), and "Conventions that look like
  bugs". Read the code to write them; mark anything you inferred rather than confirmed.
- **`.claude/skills/verify-app/app.md`**: how to start the app, the URL it serves on, who
  to sign in as (from seed data or fixtures, never real credentials), and how to read what
  an action saved (the database, the files).

## Tune the changed tier

`{{VERIFY_CHANGED}}` runs each step's `changed` command when it has one, with `{files}`
replaced by the changed files that match the step's `paths`. Set them in
`harness.config.json` where the tool supports it, for example:

```json
{ "name": "lint", "run": "{{PM}} run lint", "changed": "{{EXEC}} eslint {files}", "paths": ["**/*.{js,jsx,ts,tsx}"] }
{ "name": "test", "run": "{{PM}} run test", "changed": "{{EXEC}} vitest related --run {files}", "paths": ["src/**"] }
```

Leave a step without `changed` when its tool can't take a file list (tsc): it then runs in
full, which is always safe. Mark slow steps (build, Playwright) `"tier": "full"`.

## Prove it

1. `{{VERIFY_CHANGED}}` until it exits 0.
2. `{{VERIFY}}` until it exits 0. This is the gate CI runs.
3. `{{EXEC}} hiro-harness doctor` shows no ✗.

A failure that comes from existing code (a type error, a failing test that was already
failing) is not yours to fix in a setup: report it with the output. Never skip a test,
lower a baseline, or switch a rule off to get green.

## Stop and ask before

- adding a secret to CI, or a token for a private harness repository;
- turning on branch protection or required checks in GitHub;
- installing a linter, formatter or test runner the project doesn't already have;
- anything that would lower a check.

## Report

End with: what you changed (files), the verify and doctor output (quoted), and an "Ask"
list of the decisions above that are a person's.
