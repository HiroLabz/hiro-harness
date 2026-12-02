# This app, for the verify-app skill

The project owns this file: `hiro-harness init` never overwrites it. Fill in each section
from the code and keep it current. An agent reads it before it drives the app.

## Start it

<!--
The exact commands, and what "ready" looks like. For example:
  pnpm dev            # web on http://localhost:3000, API on :4000
How to start it on other ports for a second worktree, if that is possible.
-->

## Data

<!--
Which database or storage a local run uses, how it is created and seeded, and how to reset
it. Never a shared or production one.
-->

## Who to sign in as

<!-- The seeded users and their roles. Test credentials only, never a real secret. -->

## Reading side effects

<!--
How to confirm what an action saved. For example:
  psql "$DATABASE_URL" -c "select status from orders where id = '<id>'"
Where sent email, queued jobs and uploaded files can be read locally.
-->

## Stable handles

<!-- Roles, labels and test ids worth knowing, and the routes between the main screens. -->

## Features

<!-- One line per recipe under features/, as: [Feature](features/<name>.md): what it covers. -->

## What this setup can't prove

<!-- For example: push notifications, the production build, a paid third-party call. -->
