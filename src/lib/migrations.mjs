// checks.migrations: a glob for the project's migration files (`src/db/migrations/*.sql`).
// A migration the base branch already has has run on some database, so it is never edited,
// renamed or deleted: a change is a new migration. A new one sorts after every migration on
// the base, by its leading number when both names have one (Drizzle's 0010_name), so the
// order a database applies them in is the order they were merged in.
import { git } from './git.mjs';
import { matchesAny } from './glob.mjs';

const leadingNumber = (path) => {
  const match = /^(\d+)/.exec(path.split('/').pop());
  return match ? Number(match[1]) : null;
};

function after(name, last) {
  const a = leadingNumber(name);
  const b = leadingNumber(last);
  if (a !== null && b !== null) return a > b;
  return name.split('/').pop().localeCompare(last.split('/').pop()) > 0;
}

export function migrationProblems(root, since, glob) {
  const globs = Array.isArray(glob) ? glob : [glob];
  const atBase = git(root, ['ls-tree', '-r', '-z', '--name-only', since])
    .out.split('\0')
    .filter((path) => path && matchesAny(path, globs));
  const problems = [];
  // Committed, staged, unstaged: `git diff <base>` sees them all. Renames show as a delete.
  const changes = git(root, ['diff', '--name-status', '--no-renames', '-z', since]).out.split('\0').filter(Boolean);
  const touched = new Map();
  for (let i = 0; i < changes.length; i += 2) touched.set(changes[i + 1], changes[i]);
  const based = new Set(atBase);
  for (const [path, status] of touched) {
    if (based.has(path) && status !== 'A') problems.push(`  ${path}: ${status === 'D' ? 'deleted' : 'edited'}, but it is on the base branch`);
  }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).out.split('\0').filter((path) => path && !path.endsWith('/'));
  const added = [...[...touched].filter(([path, status]) => status === 'A').map(([path]) => path), ...untracked]
    .filter((path) => matchesAny(path, globs) && !based.has(path))
    .sort();
  const last = [...atBase].sort((a, b) => (after(a, b) ? 1 : after(b, a) ? -1 : 0)).pop();
  if (last) {
    for (const path of added) {
      if (!after(path, last)) problems.push(`  ${path}: new, but it sorts before ${last}, the last migration on the base branch`);
    }
  }
  return { problems, base: atBase.length, added: added.length };
}

export const MIGRATIONS_MESSAGE =
  'A migration on the base branch has already run on a database, so editing it changes nothing there and ' +
  'breaks a fresh one. Put the change in a new migration (your migration tool generates the next one). ' +
  'A new migration that sorts before a merged one runs out of order: regenerate it after updating from the base branch.';
