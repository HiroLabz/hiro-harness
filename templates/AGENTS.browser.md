### Prove it in the browser

Anything a user can see is proven by a Playwright test that drives the running app. A unit
test alone never proves it, and neither does reading the code.

- **One test per visible acceptance criterion**, under `e2e/`. It does what the user does:
  opens the page, clicks, types. Then it asserts what the user sees and what was saved.
- **Capture a screenshot at the moment the criterion is met**, named for what it shows:

  ```ts
  await page.screenshot({ path: '{{SCREENSHOT_DIR}}/CU-86abc123/reset-link-sent.png', fullPage: true });
  ```

  Verify fails a spec that captures none. A spec with nothing to show records why:
  `// harness-allow-no-screenshot: <reason>`.
- **Look at every screenshot yourself** before you tick the criterion: open the image. A
  passing test over a broken layout is not done.
- **List them in the pull request**, under "Screenshots", one line each on what it shows.
  `{{PR}}` refuses a pull request that lists none, or lists a file that isn't there. A change
  nobody can see (an API route, a migration) says `Not applicable: <why>` instead.
- Find elements the way a user does: `getByRole`, `getByLabel`, `getByText`. Not CSS
  classes, not test ids when a role exists.
- No fixed waits (`waitForTimeout`). Wait for what the user waits for: text, a URL, a response.
- When the issue touches layout, run it at a laptop size and a phone size, with a
  screenshot of each.
- **Check the screen with axe at the moment of the screenshot.** Verify fails a spec that
  captures a screenshot and runs no axe check: `// harness-allow-no-axe: <reason>` records a
  person's exception.
- **Every route has a spec.**{{ROUTES_RULE}} Verify lists any route no spec visits.
- **A change to the app changes a spec in the same branch.**{{SPEC_UPDATE_RULE}}
- The `e2e-tests` skill is how: layout, fixtures, data, auth, axe and flaky tests. What is
  specific to this project is in `.claude/skills/e2e-tests/e2e.md`.

`{{E2E}}` runs the Playwright tests. It is a step of `{{VERIFY}}`, so it also runs when you
try to finish and in CI, where the screenshots are kept as the `playwright` artifact.

