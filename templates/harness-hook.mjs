#!/usr/bin/env node
// Managed by hiro-harness: `hiro-harness init` rewrites this file.
//
// Every Claude Code hook in .claude/settings.json runs `node .claude/harness-hook.mjs <name>`.
// With the package installed, this hands the payload to it and passes its answer back.
// Without it (a fresh clone, a new worktree), nothing can be checked yet:
//   - session-start tells the agent to install the dependencies first
//   - the guards let everything through: the install itself is a shell command
//   - stop refuses, once, to end a turn that leaves changed files unverified
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2] ?? '';
const bin = join(root, 'node_modules/hiro-harness/bin/hiro-harness.mjs');
let input = '';
try {
  input = readFileSync(0, 'utf8');
} catch {
  // No payload on stdin.
}

if (existsSync(bin)) {
  const result = spawnSync(process.execPath, [bin, 'hook', name], { input, stdio: ['pipe', 'inherit', 'inherit'] });
  process.exit(result.status ?? 1);
}

const INSTALL = '{{INSTALL}}';
if (name === 'session-start') {
  // core.hooksPath is local config, which a clone doesn't carry. Switch the committed shims
  // on now, so a commit before the install is refused with the install command instead of
  // running no hooks at all. A project hook manager (husky, lefthook) is left alone.
  let mode = 'githooks';
  try {
    mode = JSON.parse(readFileSync(join(root, 'harness.config.json'), 'utf8')).hooks ?? 'githooks';
  } catch {
    // No readable config: the default.
  }
  const current = spawnSync('git', ['-C', root, 'config', '--get', 'core.hooksPath'], { encoding: 'utf8' });
  if (mode === 'githooks' && existsSync(join(root, '.githooks', 'pre-commit')) && !(current.stdout ?? '').trim()) {
    spawnSync('git', ['-C', root, 'config', 'core.hooksPath', '.githooks']);
  }
  console.log(`hiro-harness is not installed in this checkout, so none of its checks are running. Before anything else, install the dependencies: ${INSTALL}`);
}
if (name === 'stop') {
  let payload = {};
  try {
    payload = JSON.parse(input);
  } catch {
    // Treat it as a first stop.
  }
  // Already continuing because of a Stop hook, or nothing uncommitted: let it end.
  if (payload.stop_hook_active) process.exit(0);
  const status = spawnSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' });
  if (status.status !== 0 || !(status.stdout ?? '').trim()) process.exit(0);
  console.error(`verify: DID NOT RUN. hiro-harness is not installed in this checkout, so this work is not verified. Install the dependencies (${INSTALL}), then finish again.`);
  process.exit(2);
}
process.exit(0);
