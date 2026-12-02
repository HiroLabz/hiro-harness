# This project's e2e suite, for the e2e-tests skill

The project owns this file: `hiro-harness init` never overwrites it. Fill in each section
from the code and keep it current. An agent reads it before it writes or runs a spec.

## Start the e2e stack

<!--
The exact commands, and what "ready" looks like. For example:
  pnpm run test:e2e   # starts web on :3100 and the API on :8100 through webServer
Which servers start, on which ports, and whether playwright.config.ts starts them.
The e2e database: its name or file, how it is created, and how it is kept apart from dev.
-->

## Seed data and reset

<!--
What the e2e database holds before a run, how it is seeded, and how to reset it.
Whether the app has a reset, or each test deletes what it created.
-->

## Accounts and roles

<!-- The seeded users, their roles and the storageState file each uses. Test credentials only. -->

## Fixtures

<!-- Each fixture in e2e/fixtures.ts, one line on what it gives a test (api, seeded data, checkPage). -->

## Areas and spec folders

<!-- One line per area, as: Items: e2e/tests/items/ (list, create, edit). -->

## Known quirks

<!-- Anything that surprised a session: slow first load, a third-party stand-in, a route verify can't see. -->
