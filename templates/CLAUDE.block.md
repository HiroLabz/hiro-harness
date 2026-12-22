<!-- hiro-harness:start (managed by hiro-harness {{VERSION}}; `hiro-harness init` replaces this block) -->
@AGENTS.md

## Claude Code in this repository

Everything that holds for any agent is in `AGENTS.md`, imported above. This is only what
is specific to Claude Code: the hooks in `.claude/settings.json`, which run
`.claude/harness-hook.mjs`, which runs the `hiro-harness` package from `node_modules`.

| When | Hook | What it does |
|---|---|---|
| A session starts | `session-start` | If dependencies aren't installed, tells you to install them first: until then no check can run. |
| You try to finish a turn | `stop` | Runs the changed tier of verify (`{{VERIFY_CHANGED}}`) if this session changed anything that isn't docs. A failure comes back to you with the output: fix it and finish again. |
| A subagent finishes | `subagent-stop` | If it worked in a git worktree of its own, runs the same tier there and hands a failure back to it. Agents sharing your checkout are verified together by your `stop`. |
| Before a shell command | `bash-guard` | Refuses `--no-verify`, a branch name outside the pattern, `gh pr create` (use `{{PR}}`), `--allow-drop`, a verdict recorded by anyone but the `independent-verifier` agent, and a commit carrying the `E2E-Not-Needed:` waiver. |
| Before a file edit | `edit-guard` | Refuses a hand edit to `harness.baseline.json`, and a skipped test with no recorded reason. |

A refusal names the command to run instead. Run it. A hook message that says `FAILED` or
`DID NOT RUN` is never a pass.

### Skills

| Skill | Use it |
|---|---|
| `verify-app` | Before you tick an acceptance criterion or say a user-visible change works. It drives the running app the way a user would and keeps screenshots, a trace and proof of what was saved. What is specific to this app is in `.claude/skills/verify-app/app.md`: read it, and keep it current. |
| `engineering` | For a feature, a bug whose cause is not known, a refactor, a performance problem, an investigation, or a deep review. It routes to a playbook. It also holds the methods the pull request needs (independent verification, blast radius), upkeep of the feature recipes, and `correct`, for a mistake that happened twice. |
| `harness-setup` | Right after the harness is installed, or when `{{EXEC}} hiro-harness doctor` reports a problem. It fills the project sections, adds missing scripts, and runs verify until green. |
{{E2E_SKILL_ROW}}| `maintain-docs` | After a run of merges, before a handoff, or when a change alters behaviour a doc describes. It brings the docs back in line with the code. |

Step 3 of the loop is plan mode: write the plan there, and write no code until it has been
read. Before the pull request, run `/code-review` and act on what it finds, and follow
the `engineering` skill's `methods/blast-radius.md` for the PR's "## Blast radius" section.
<!-- hiro-harness:end -->
