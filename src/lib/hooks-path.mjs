// Switches the git hooks on in a checkout. core.hooksPath is local git config, which a clone
// doesn't carry, so the prepare script, `setup` and the session-start hook all call this.
// It only ever sets an unset value, or moves the pre-0.4 one: a hooks path the project
// chose for itself (husky, lefthook) is never overwritten.
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS_PATH, LEGACY_HOOKS_PATH } from './config.mjs';
import { git } from './git.mjs';
import { GIT_HOOKS } from './preflight.mjs';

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
    git(root, ['config', 'core.hooksPath', HOOKS_PATH]);
    return HOOKS_PATH;
  }
  return current;
}
