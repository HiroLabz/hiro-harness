---
name: verify-app
description: Prove a change works in the running app, the way a user or an operator would use it. Start the app, drive the real entry point (a browser with Playwright for a web app, HTTP for an API, the device runner for a mobile app), capture screenshots and a trace, and confirm what the action saved. Use before ticking an acceptance criterion, before saying a user-visible change is done, or when asked to run, screenshot or demo the app.
---

<!-- hiro-harness:managed ({{VERSION}}). `hiro-harness init` replaces this file. What is specific to this project goes in app.md and features/, beside it. -->

# Verify in the running app

`{{VERIFY}}` is the definition of done: it says the code is well formed and the tests pass.
This skill answers the other question: does the feature work when someone uses it? It adds
proof to the gate. It never replaces it.

Read `app.md` in this folder first. It says how this project's app is started, who to sign
in as, where its data lives, and how to check it is healthy. Then read `features/README.md`:
the feature map, one recipe per thing a user can do. If either still has unfilled
placeholders, fill them in from the code and the README as you go: the next session needs
them.

## 1. Launch

Start the app the way `app.md` says, in this worktree, on its own ports and its own data.
Never point a run at a shared or production database.

Before driving anything, check that what is running is this checkout's code:

- the process started after your last edit, or reloads on change;
- the URL answers, and the page or the health route is the one you expect;
- the seed data `app.md` describes is there.

A stale server proves old code. If in doubt, restart it.

Then run the **Doctor** check from `app.md`: one read-only command or short list that answers
"is this instance worth driving?" (the process is this checkout's, the port is ours, the
database is migrated and seeded, the sign-in works). Run it before the first drive, and again
after any drive that failed or surprised you. Never drive an instance you haven't checked
since it last did something unexpected. If `app.md` has no Doctor section, write one.

## 2. Drive the real entry point

Find the feature in `features/README.md` and follow its recipe. A recipe lists every entry
point to the feature: a proof that drives one convenient entry point is incomplete when the
map lists others. No recipe yet: drive it as below, then write one (step 6).

| The change is seen through | Drive it with |
|---|---|
| A web page | A Playwright spec under `e2e/`, run with `{{E2E}}` |
| An HTTP API | Real requests against the running server (`curl`, or a Playwright `request` spec) |
| A mobile app | The project's device runner (`app.md` names it), or the web build if there is one |
| A job, a queue, a CLI | The command or trigger a person would use, then read what it left behind |

For a web page, the proof is a Playwright spec that stays in the repository:

```ts
import { expect, test } from '@playwright/test';

test('CU-86abc123: a member can ask for a reset link', async ({ page }) => {
  await page.goto('/reset');
  await page.screenshot({ path: '{{SCREENSHOT_DIR}}/CU-86abc123/01-reset-form.png', fullPage: true });
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('Check your inbox')).toBeVisible();
  await page.screenshot({ path: '{{SCREENSHOT_DIR}}/CU-86abc123/02-reset-link-sent.png', fullPage: true });
});
```

Run one spec while you work, with a trace, and watch it when a step surprises you:

```bash
{{EXEC}} playwright test e2e/reset.spec.ts --trace on
{{EXEC}} playwright test e2e/reset.spec.ts --headed
{{EXEC}} playwright show-trace test-results/<run>/trace.zip
```

## 3. Proof standards

- **Take the real user path.** Sign in, click the buttons a user clicks, upload through
  the form's own file input. Never call an internal API to fake a UI step, set component
  state, or switch on a mock that production doesn't have.
- **Show the action and the state it produced.** A screenshot before the action and one
  after, not only the final screen.
- **Open every screenshot and look at it.** A passing assertion over a broken layout, a
  blank page or an error banner is not proof.
- **Confirm the side effect, not only the screen.** Read what the action saved: the
  database row, the file, the queued job, the email in the dev mailbox. `app.md` says how.
  A screen that says "Saved" with no row behind it is a bug you have just found.
- **Mock only where production already isolates.** A stand-in for a paid third party is
  fine when the project provides one. Everything else is real: the database, the queue,
  the storage.
- **Cover the unhappy path the issue names.** Invalid input, an empty state, a permission
  the user doesn't have.
- **Never weaken a journey to make it pass.** When the seed data lacks what a journey needs,
  the journey fails and the reason goes in the recipe's Gotchas. A softer end state is not a
  pass.
- **Check what a dry run or a test mode really skips** by looking (files, network, rows),
  not by trusting its name.
- **Find elements the way a user does:** `getByRole`, `getByLabel`, `getByText`. No fixed
  waits: wait for the text, the URL or the response.
- **When layout is part of the issue,** run it at a laptop size and a phone size.

## 4. Evidence

| Evidence | Where |
|---|---|
| Screenshots | `{{SCREENSHOT_DIR}}/<ISSUE-ID>/NN-<what-it-shows>.png` |
| Trace | `test-results/` (`--trace on`) |
| Side effects | The query or command you ran, and its output, quoted in your report |

Then, in the pull request body:

- tick each acceptance criterion only after you drove it, and say how beside it;
- list the screenshots under "Screenshots", one line each on what it shows;
- say which entry points you did not drive, and why. Never report one as verified through
  a different path.

## 5. Clean up

Stop what you started, and only that: the processes by the pid you recorded, never by
name. Remove the data you created if `app.md` says how. Leave `test-results/` alone: it is
ignored by git and it is the evidence. Clean up after a failed attempt too, so it doesn't
leave a process or a port behind. Afterwards, check the evidence is still where you said it
is: a cleanup that removed the proof failed.

## 6. Leave it better

If you learned something the next session needs (a login, a seed, a handle that is stable,
a trap), write it into `app.md`. If you drove a feature that has no recipe, or whose recipe
was wrong, write or fix `features/<feature>.md` in this shape (the README beside it has the
same outline):

```markdown
# <Feature>

<What a user does with it, in one or two sentences.>

## Sub-features
## How to get to it (user's view)
## Driving it
## What proves it worked
## Gotchas
```

"What proves it worked" is the observable end state: the screen and the side effect (a row,
a file, an email). Name the spec and the source files in backticks: `{{VERIFY}}` checks that
they exist, so a recipe can't silently point at a file that moved. "Gotchas" says the state
the drive needs (which seed, which user, whether an earlier run uses it up) and how to get
back to it. Add the feature to the index in `features/README.md`; verify refuses a recipe
the index doesn't list. A recipe you
haven't driven end to end once is a draft: say so in its first line until you have.

When the map has drifted across many features, follow the `engineering` skill's
`methods/maintain-verification-skill.md` instead of fixing it piecemeal.
