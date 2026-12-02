<!--
Open the PR with:
  {{PR}} --title "<type>(<scope>): <summary>" --body-file <this template, filled in>
It refuses until a verify passed the pushed tree, and appends the "Verification" section
itself, so don't add one. After another push, refresh it: {{PR}} --update <number>
-->

Closes CU-86abc123 <!-- the ClickUp task id -->

## What changed and why

<!-- What was wrong or missing, and for whom. Then what happens now. Two or three sentences. -->

## Acceptance criteria

<!--
One checkbox per criterion, copied from the ClickUp task. Tick it only after you checked
it in the running app, and write the evidence after " — ": the steps, and what it left
behind (a row, a file, a screenshot). A ticked box with no evidence is refused.
-->

- [ ] <criterion> — <how it was checked>

{{SCREENSHOTS_SECTION}}## Decisions and tradeoffs

<!-- Choices the issue didn't settle, the option you took, and why. "None" is a fine answer. -->

## Affected boundaries

<!-- Modules, APIs, data shapes or other teams' code this touches beyond its own feature. "None" is a fine answer. -->

## Checks run beyond verify

<!-- Anything you ran or proved by hand that verify doesn't: a migration on a copy, a load test, a device. "None" is a fine answer. -->

## AI review

<!-- What the AI review found, and what you changed because of it. "No findings" is a fine answer. -->

## Remaining limitations

<!-- What this leaves out, known rough edges, and the ClickUp task for each. "Nothing" is a fine answer. -->
