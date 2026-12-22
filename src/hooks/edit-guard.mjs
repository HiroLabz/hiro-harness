#!/usr/bin/env node
// Claude Code hook, PreToolUse on Write, Edit and MultiEdit: refuses the two edits that
// game the checks, before they land. Exit 2 blocks; the reason on stderr goes to the agent.
//
//   - a hand edit to harness.baseline.json (the test ratchet's record)
//   - a skipped or focused test written into a test file with no recorded reason
//
// verify fails both anyway (the ratchet, and the skipped-tests check), so this is the
// early warning and verify is the guarantee.
//
// By hand:
//   echo '{"tool_input":{"file_path":"'"$PWD"'/harness.baseline.json"}}' \
//     | pnpm exec hiro-harness hook edit-guard; echo "exit=$?"
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { BASELINE_FILE, hasHarness, loadConfig, script } from '../lib/config.mjs';
import { logDecision } from '../lib/decisions.mjs';
import { repoRoot } from '../lib/git.mjs';
import { isTestFile, unexplainedSkips } from '../lib/tests-scan.mjs';
import { VERIFIER } from '../lib/verdict.mjs';

let payload = {};
try {
  payload = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}
const input = payload.tool_input ?? {};
if (typeof input.file_path !== 'string') process.exit(0);

const cwd = payload.cwd ?? process.cwd();
const file = isAbsolute(input.file_path) ? input.file_path : resolve(cwd, input.file_path);
// Git reports the real path of the checkout, so resolve symlinks in the file's path too
// (through its nearest existing folder: the file itself may be new).
function realPath(target) {
  if (existsSync(target)) return realpathSync(target);
  const parent = dirname(target);
  return parent === target ? target : join(realPath(parent), basename(target));
}
// The checkout the file is in, which may not be the session's: an agent can edit a linked
// worktree by its absolute path, and the rules hold there too.
const existingDir = (target) => (existsSync(target) || dirname(target) === target ? target : existingDir(dirname(target)));
const root = repoRoot(existingDir(dirname(file))) ?? repoRoot(cwd);
if (!hasHarness(root)) process.exit(0);
const path = relative(root, realPath(file));
if (path.startsWith('..')) process.exit(0);
const config = loadConfig(root);

function refuse(reason) {
  logDecision(root, { source: 'edit-guard', decision: 'refused', reason });
  console.error(`Refused: ${reason}`);
  process.exit(2);
}

if (payload.agent_type === VERIFIER) {
  refuse('the independent verifier never changes the code it judges. Write the report outside the checkout, and report the problem as a finding.');
}

if (path === BASELINE_FILE) {
  refuse(
    `${BASELINE_FILE} is written by \`${script(config, 'verify')}\`, never by hand: it records the test drops and screenshot exemptions a person decided. ` +
      'Test counts are compared with the base branch, so adding tests needs nothing here. If tests were removed, restore them or stop and report the numbers: lowering the bar is a person\'s decision.',
  );
}

if (isTestFile(path, config)) {
  const written = [input.content, input.new_string, ...(input.edits ?? []).map((edit) => edit.new_string)]
    .filter((text) => typeof text === 'string')
    .join('\n');
  const skips = unexplainedSkips(written, path);
  if (skips.length > 0) {
    refuse(
      `this edit skips or focuses a test: \`${skips[0].text}\`. A skipped test is not a passing test: make it pass. ` +
        `If a person has decided it stays skipped, the line above it records why: ${/\.py$/.test(path) ? '#' : '//'} harness-allow: <reason>`,
    );
  }
}
process.exit(0);
