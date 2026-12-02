# Area docs

One file per area of the code: its conventions and its traps. `AGENTS.md` stays short and
points here from its reading map.

## Adding one

1. Create `docs/agents/<area>.md`. Start it with frontmatter naming the files it covers:

   ```markdown
   ---
   paths:
     - "src/db/**"
     - "migrations/**"
   ---

   # Database

   Read before touching a table, a column or a migration.
   ```

2. Link it into Claude Code's rules, so it loads by itself when a session opens a matching
   file:

   ```bash
   mkdir -p .claude/rules
   ln -s ../../docs/agents/<area>.md .claude/rules/<area>.md
   ```

3. Add a row to the reading map in `AGENTS.md`.

## What goes in one

- What the code promises in this area, and where that promise is tested.
- Traps: the mistake, why it's a mistake, and the right way.
- For every rule, what enforces it. A rule only this page enforces is the weakest kind:
  see "Same mistake twice? Add a check" in `AGENTS.md`.

Leave out anything a reader gets from the code itself.
