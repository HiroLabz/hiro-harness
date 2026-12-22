# Feature map

The project owns this folder: `hiro-harness init` creates this file once and never
overwrites it. Each file beside it is one recipe for one thing a user can do: how to reach
it, how to drive it, and what end state proves it worked. The verify-app skill follows these
recipes; the engineering skill's
maintain-verification-skill method keeps them honest.

Start with the three to five features users rely on most. A recipe nobody has driven end to
end yet says "Draft" in its first line.

## Features

<!-- One line per recipe, as: - [Feature](<feature>.md): what it covers. -->

## A recipe's outline

```markdown
# <Feature>

<What a user does with it, in one or two sentences.>

## Sub-features

<The variants worth driving separately: each role, each entry point, the empty state.>

## How to get to it (user's view)

<The route, the menu, the button. Every entry point a user has, not only the shortest.>

## Driving it

<The Playwright spec or the commands, with this app's real handles: roles, labels, routes.
Name files in backticks (`e2e/<feature>.spec.ts`): verify checks they exist.>

## What proves it worked

<The screen after the action, and the side effect: the row, the file, the email, and how to read it.>

## Gotchas

<The state it needs (seed, user, flags) and how to reset it; what a run uses up; timing;
flaky handles; what this setup can't reach and why.>
```
