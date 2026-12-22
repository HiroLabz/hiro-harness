# This app, for the verify-app skill

The project owns this file: `hiro-harness init` never overwrites it. Fill in each section
from the code and keep it current. An agent reads it before it drives the app.

## Start it

<!--
The exact commands, and what "ready" looks like. For example:
  pnpm dev            # web on http://localhost:3000, API on :4000
How to start it on other ports for a second worktree, if that is possible.
-->

## Doctor

<!--
One read-only check that says whether a running instance is worth driving, run before the
first drive and after any drive that surprised you. For example:
  curl -fsS http://localhost:4000/health   # this checkout's build, database reachable
  psql "$DATABASE_URL" -Atc "select count(*) from users"   # migrated and seeded: 2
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

The feature map is `features/README.md`: one recipe per thing a user can do.

## What this setup can't prove

<!-- For example: push notifications, the production build, a paid third-party call. -->
