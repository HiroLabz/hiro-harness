---
name: maintain-docs
description: Do a pass over this repository's documentation and bring it back in line with the code. Covers commands, paths, environment variables and defaults, ports, versions, behaviour and issue references in AGENTS.md, CLAUDE.md, README, docs/ and the skill docs. Use after a run of merges, before a handoff, when a pull request changed behaviour a doc describes, or when asked to update, refresh, audit or check the docs. The code is the source of truth, and dated records are annotated, never rewritten.
---

<!-- hiro-harness:managed ({{VERSION}}). `hiro-harness init` replaces this file. -->

# Maintain the docs

The job is to make every living doc say what the code does today, with evidence for each
change, and to leave dated records alone. The pass writes no code. When code and doc
disagree and the code looks wrong, that is an issue to file, not a doc to bend.

A docs pass is work like any other: it starts from a ClickUp task, on its own branch off
`{{BASE}}`, and ends in a pull request (`AGENTS.md`, "One issue, start to finish").

## 1. Pick the scope

- **Incremental (the default).** Everything merged since the last docs pass, which is the
  last commit with a `Docs-Pass: maintain-docs` trailer:

  ```bash
  base=$(git log -1 --grep='^Docs-Pass: maintain-docs' --format=%H origin/{{BASE}})
  git log --oneline "${base:-$(git rev-list --max-parents=0 HEAD)}"..origin/{{BASE}}
  git diff --stat "$base"..origin/{{BASE}} -- . ':!*.md'
  ```

  Read the merged pull requests' titles and bodies too
  (`gh pr list --state merged --base {{BASE}}`). They say what changed in words.
- **Full sweep.** When there is no earlier pass, when asked for an audit, or when the range
  is more than about 40 pull requests. Every living doc is read end to end.
- **One pull request.** Only the docs a single change touches, before opening it.

## 2. Know which docs are living

| Living: must match the code | Historical: never rewrite |
|---|---|
| `AGENTS.md` outside the hiro-harness block, and `CLAUDE.md` outside its block | Dated reports, postmortems, decision records |
| `README.md`, `CONTRIBUTING.md`, `.github/pull_request_template.md` | Results files: measurements are never edited |
| `docs/agents/*.md` (the traps, one per area: keep their voice) | |
| Other docs under `docs/` that describe how things work now | |
| `.claude/skills/verify-app/app.md` and its `features/` | |

Leave the blocks between the `hiro-harness` markers alone: `hiro-harness init` writes
them. If one is wrong, that is an issue for the harness.

A historical record describes a moment. When one would mislead someone acting on it today,
add one line at the top, `> Superseded in part: <what>, see <living doc or issue>.`, and
don't touch its body.

## 3. The mechanical half

For each living doc, check every claim that names something:

| Claim | Check it against |
|---|---|
| A file or folder path | It exists. If not, find what it became: `git log --follow --diff-filter=R -- '<old path>'` |
| A command or script | `package.json` scripts, in the root and in the package it names |
| An environment variable or default | The config module that reads it, and `.env.example` |
| A port, a URL, a route | The code that binds or defines it |
| A version | `package.json`, `.nvmrc`, the lockfile |
| A branch, commit or verify rule | `harness.config.json` |
| A link to another doc or heading | The target exists |
| An issue said to be open | Its state in ClickUp. If closed, rewrite the line in the present tense with the outcome |

Each miss is a lead, not a verdict. Read the line before changing it.

## 4. The semantic half

A doc can name only things that exist and still describe behaviour that changed last week.
This is most of the value. For each change in scope, ask which docs describe the behaviour
it changed, then read those passages beside the code:

```bash
git diff --name-only "$base"..origin/{{BASE}} | xargs -n1 basename | sed 's/\.[^.]*$//' | sort -u \
  | xargs -I{} grep -rln --include='*.md' {} . | sort | uniq -c | sort -rn
```

Rules for the edits:

- **Evidence for every change.** Note the `file:line` or the pull request. Don't write a
  claim you haven't just read in the code.
- **Prefer pointing to stating.** A doc that hard-codes a number (a test count, a size)
  is stale by the next merge. Say where the number lives, unless it is a dated measurement.
- **Keep each doc's voice and density.** In `docs/agents/*.md`, when a trap was fixed,
  describe the check that now holds it. Don't delete the warning: the trap is why the
  check exists.
- **Don't widen the scope.** A doc that is merely clumsy isn't stale. A rewrite is its own
  issue.
- **Touch no code.** The one exception is a comment that is factually wrong.

## 5. Finish

- Run `{{VERIFY}}`. Some projects' tests read docs and config, and the Stop hook runs it
  anyway.
- Commit with the trailer, so the next incremental pass starts here:

  ```
  docs: bring docs in line with the code through <short sha>

  Docs-Pass: maintain-docs
  ```

- In the pull request body, a table of what changed, `doc | was | now | evidence`, and the
  historical records you annotated.
- File every "the code looks wrong" finding, and any doc work left undone, as a ClickUp
  issue, and link it from the pull request.
- Report the counts: docs checked, claims fixed, records annotated, issues filed, and
  anything that needs a person's decision.
