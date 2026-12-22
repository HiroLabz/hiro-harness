// Switches the git hooks on in a checkout. core.hooksPath is local git config, which a clone
// doesn't carry, so the prepare script, `setup` and the session-start hook all call this.
// It only ever sets an unset value, or moves the pre-0.4 one: a hooks path the project
// chose for itself (husky, lefthook) is never overwritten.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HOOKS_PATH, LEGACY_HOOKS_PATH } from './config.mjs';
import { git } from './git.mjs';
import { GIT_HOOKS } from './preflight.mjs';

// With extensions.worktreeConfig on, each worktree may have settings of its own, and writing
// the shared config would change them all.
export const hooksPathArgs = (root) =>
  ['config', ...(git(root, ['config', '--type=bool', '--get', 'extensions.worktreeConfig']).out === 'true' ? ['--worktree'] : []), 'core.hooksPath', HOOKS_PATH];

export function ensureHooksPath(root, config) {
  if ((config.hooks ?? 'githooks') !== 'githooks') return null;
  for (const hook of GIT_HOOKS) {
    const path = join(root, HOOKS_PATH, hook);
    try {
      if (existsSync(path)) chmodSync(path, 0o755);
    } catch {
      // A read-only checkout keeps the mode git gave it.
    }
  }
  const current = git(root, ['config', '--get', 'core.hooksPath']).out;
  if (!current || current === LEGACY_HOOKS_PATH) {
    git(root, hooksPathArgs(root));
    return HOOKS_PATH;
  }
  return current;
}

// Claude Code puts an agent's worktree at .claude/worktrees/ inside the checkout. Git lists it
// as an untracked folder, `git add -A` would commit it as a broken submodule, and the tree's
// fingerprint would change each time the agent commits. The local exclude file is shared by
// every worktree and is never committed, so no project file changes.
const NESTED_WORKTREES = '/.claude/worktrees/';
export function excludeAgentWorktrees(root) {
  const { ok, out } = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
  if (!ok || !out) return;
  try {
    const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
    if (current.split('\n').includes(NESTED_WORKTREES)) return;
    mkdirSync(dirname(out), { recursive: true });
    appendFileSync(out, `${current === '' || current.endsWith('\n') ? '' : '\n'}${NESTED_WORKTREES}\n`);
  } catch {
    // A read-only git folder: the file lists below still leave nested checkouts out.
  }
}
