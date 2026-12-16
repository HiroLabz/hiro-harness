---
name: e2e-tests
description: Keep the Playwright e2e suite complete and current. Use when writing, updating or fixing Playwright e2e tests; whenever a change touches pages, components, API routes or the data a user sees; when verify reports an uncovered route, a missing spec update, a missing screenshot or a missing axe check; and when an e2e test is flaky.
---

<!-- hiro-harness:managed ({{VERSION}}). `hiro-harness init` replaces this file. What is specific to this project goes in e2e.md, beside it. -->

# Keep the e2e suite complete

The Playwright suite under `e2e/` is how this project proves what a user sees. It has to
cover every route and change with the code. `{{VERIFY}}` checks both.

Read `e2e.md` in this folder first. It says how the e2e stack starts, which database it
uses, the seed data, the fixtures and where each area's specs live. If it still has
unfilled prompts, fill them in from the code as you go.

## The rules verify enforces

| Rule | What you will see |
|---|---|
| Every Next.js page route and every API path in the OpenAPI schema is visited by at least one spec | Verify lists the uncovered routes |
| A branch that changes app code (UI or API) adds or changes a spec under `e2e/` | Verify fails the branch |
| Every spec captures a screenshot | Verify lists the specs that don't |
| Every spec that captures a screenshot runs an axe check | Verify lists the specs that don't |

- Routes are matched from string literals in specs: `page.goto('/items')`,
  ``request.get(`${API_URL}/items/${id}`)``. A dynamic segment (`[id]`, `{item_id}`) matches
  any value. When `e2e.routeHelpers` names the app's route module, a call to one of its
  helpers in code (`page.goto(routes.items.detail(item.id))`) counts too; a helper that is
  only imported, referenced without a call, or named in a comment, a test title or another
  string does not. A route built any other way doesn't
  count, so write the path out or call the helper.
- Only a person can waive the spec rule for a branch, with an `E2E-Not-Needed: <reason>`
  trailer on a commit. Never add it yourself.
- An API-only spec has nothing to screenshot. It records why: `// harness-allow-no-screenshot: <reason>`.
- A spec that screenshots but can't run axe records why: `// harness-allow-no-axe: <reason>`.

## When the code changes, the spec changes with it

- Update the spec in the same branch as the code. A renamed label, role, heading or route
  means the spec's locator or path changes too.
- Never delete a spec, weaken an assertion or loosen a locator to make it pass. A failing
  spec after your change means the change broke something, or the spec describes old
  behaviour on purpose. Find out which.
- A feature that is removed takes its spec with it. Say so in the pull request.

## Layout

```
e2e/
  fixtures.ts                  # test.extend: api, seeded data, axe
  tests/<area>/<feature>.spec.ts
```

- One `test.describe` per feature. A test for a new acceptance criterion starts its title
  with the ClickUp task id: `test('CU-86abc123: a member can ask for a reset link', ...)`.
- Shared setup lives in `e2e/fixtures.ts` as fixtures made with `test.extend`. Specs import
  `test` and `expect` from there, not from `@playwright/test`.
- No page-object class hierarchies. When steps repeat, write a small function that takes
  `page` and does one thing.

## Locators and waiting

- `getByRole`, `getByLabel`, `getByText` first. `getByTestId` only when the element has no
  role or accessible name, and then add the name to the app if you can.
- Assert with web-first assertions, which retry: `await expect(locator).toBeVisible()`,
  `toHaveText`, `toHaveURL`. Not `expect(await locator.isVisible()).toBe(true)`.
- Never `page.waitForTimeout`. Wait for what a user waits for: text, a URL, a response.
- Never `{ force: true }` to get past an actionability check. If Playwright can't click it, a
  user probably can't either.

## Data

- Each test makes its own data through the API with the `api` fixture, and asserts on that.
  No test depends on another test or on the order they run in.
- e2e runs against its own database, set by the project's e2e config. Never the dev database
  or a shared one.
- When the app has no reset between runs, delete what the test created.

## Auth

Once the app has sign-in:

- Sign in once in a `setup` project and save `storageState`. Other projects depend on it and
  reuse the file.
- Test the sign-in screen itself in one spec only, which starts signed out.

## Accessibility and screenshots

Run axe at the same moment as the screenshot: the state you show is the state you check.
Use `@axe-core/playwright` through a fixture:

```ts
// e2e/fixtures.ts
import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Page } from '@playwright/test';

export const test = base.extend<{ checkPage: (page: Page, file: string) => Promise<void> }>({
  checkPage: async ({}, use) => {
    await use(async (page, file) => {
      await page.screenshot({ path: `{{SCREENSHOT_DIR}}/${file}`, fullPage: true });
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  },
});
export { expect };
```

```ts
// e2e/tests/items/create-item.spec.ts
import { expect, test } from '../../fixtures';

test.describe('create item', () => {
  test('CU-86abc123: a member adds an item and sees it in the list', async ({ page, checkPage }) => {
    await page.goto('/items/new');
    await page.getByLabel('Title').fill('Desk lamp');
    await page.getByRole('button', { name: 'Add item' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Desk lamp' })).toBeVisible();
    await checkPage(page, 'CU-86abc123/item-added-to-list.png');
  });
});
```

Verify counts a `checkPage(` call as both the screenshot and the axe check. Keep that
name: a helper under another name needs `e2e.screenshotPattern` and `e2e.axePattern` in
`harness.config.json` extended to match it, and that is a person's change.

- Save to `{{SCREENSHOT_DIR}}/CU-86abc123/<what-it-shows>.png`, `fullPage: true`.
- Open each screenshot and look at it. A green test over a broken layout is not done.
- When the change touches layout, capture a laptop size and a phone size: a second project in
  `playwright.config.ts`, or `test.use({ viewport: { width: 390, height: 844 } })`.
- Fix a violation in the app. Never exclude a rule or an element to silence axe.

## API specs

- Use Playwright's `request` against the API. Assert the status and the exact JSON body.
- One spec per endpoint group: `e2e/tests/api/items.spec.ts`.
- Cover the unhappy paths: a 422 for invalid input, a 404 for a missing id, a 401 or 403 where
  auth applies.

```ts
// harness-allow-no-screenshot: API only, nothing on screen
test('GET /items/{id} returns 404 for a missing item', async ({ request }) => {
  const response = await request.get(`${API_URL}/items/999999`);
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({ detail: 'Item not found' });
});
```

## Production-like runs

- CI runs the suite against a production build (`next build && next start`), with
  `forbidOnly` set and `--fail-on-flaky-tests`. Locally, `next dev` is fine.
- A flaky test is a bug. Fix it now, in the app or the spec. Never add retries.

## Commands

```bash
{{E2E}}                                                    # the whole suite
{{EXEC}} playwright test e2e/tests/items/create-item.spec.ts --trace on
{{EXEC}} playwright test e2e/tests/items/create-item.spec.ts --headed
{{EXEC}} playwright test --ui
{{EXEC}} playwright show-trace test-results/<run>/trace.zip
{{EXEC}} playwright codegen <url>
```

`codegen` is a starting point only. Rewrite what it records with role and label locators
before you keep it.

## Debugging a failure

1. Read the error and open the trace. Most failures say what they are.
2. Reproduce with the one spec, `--trace on`, `--headed` if you need to watch.
3. Find the cause. Fix it in the app or in the spec, and say which in your report.
4. Never add retries, raise a timeout or add a wait to hide it.

## Done means

- [ ] Every route this branch added or renamed is visited by a spec
- [ ] Specs for changed behaviour changed in the same branch; none deleted or loosened to pass
- [ ] Each new acceptance criterion has a test titled with its ClickUp task id
- [ ] Each spec screenshots and runs axe, or records why it doesn't
- [ ] You opened every screenshot; phone and laptop sizes when layout changed
- [ ] Each test makes its own data and passes alone and in any order
- [ ] `{{E2E}}` passes with no retries, and `{{VERIFY}}` exits 0
- [ ] Anything new about the e2e stack is written in `e2e.md`
