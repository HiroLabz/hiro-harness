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

## Test steps

<!--
Numbered steps a person can follow in the running app to see this change work: where to
start, who to sign in as, what to do, and what they should see. Name the feature recipe(s)
this branch changed (.claude/skills/verify-app/features/) and follow their steps.
A branch with no feat or fix commit (a refactor, a build change) can remove this section.
-->

1. <step>

{{SCREENSHOTS_SECTION}}## Decisions and tradeoffs

<!-- Choices the issue didn't settle, the option you took, and why. "None" is a fine answer. -->

## Blast radius

<!--
What this could break outside its own diff, from the engineering skill's
blast-radius method. Lead with the one
fact the change is safe because of, and how far you proved it:
  Safe because: <the fact> — <the test or command that proves it, or "unproven">
Then each real risk (how it breaks, file:line, how to check) and what you checked and cleared.
A change that reaches nothing outside its own feature writes "None: <why>" instead.
-->

## Checks run beyond verify

<!-- Anything you ran or proved by hand that verify doesn't: a migration on a copy, a load test, a device. "None" is a fine answer. -->

## AI review

<!-- What the AI review found, and what you changed because of it. "No findings" is a fine answer. -->

## Remaining limitations

<!-- What this leaves out, known rough edges, and the ClickUp task for each. "Nothing" is a fine answer. -->
