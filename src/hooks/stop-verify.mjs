#!/usr/bin/env node
// Claude Code hook: verify exiting 0 is the definition of done, and the agent can't skip it.
//
// Three modes, wired up in .claude/settings.json:
//   --session-start   remember the tree this session started from, and make sure the git
//                     hooks are switched on in this checkout
//   --user-prompt     a person is back: restore the failure budget
//   (default)         the Stop hook: run verify, and block the turn from ending if it fails
//
// On a failure it exits 2. Claude Code then hands the output below to the agent, which
// keeps working: the loop on the "how we work" page.
//
// A Stop hook fires at the end of every turn, questions included, so everything before the
// run is a gate:
//   1. this session changed nothing             silent exit 0
//   2. this exact tree already passed verify    silent exit 0
//   3. another verify is running here           say so, exit 0
// And one limit after it: verify blocks at most twice in a row with nobody typing. The next
// run still happens and reports honestly, but a failure no longer blocks, so a session is
// never trapped in a loop. --user-prompt restores the budget.
// A message that isn't PASSED never reads as a green light: it says FAILED or DID NOT RUN.
//
// By hand:
//   echo '{"session_id":"try"}' | pnpm exec hiro-harness hook session-start
//   echo '{"session_id":"try"}' | pnpm exec hiro-harness hook stop; echo "exit=$?"
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasHarness, loadConfig } from '../lib/config.mjs';
import { ensureHooksPath } from '../lib/hooks-path.mjs';
import { coveringPass, currentBranch, fingerprint, git, repoRoot, stateDir } from '../lib/git.mjs';
import { matchesAny } from '../lib/glob.mjs';
import { isProtected } from '../lib/rules.mjs';
import { logDecision } from '../lib/decisions.mjs';

const VERIFY = join(dirname(fileURLToPath(import.meta.url)), '..', 'verify.mjs');
const UNVERIFIED = "This tree is not verified. CI's verify is the authority.";

function readPayload() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return {};
  }
}

// A Stop hook's JSON stdout: `systemMessage` is what the person sees.
function say(message) {
  console.log(JSON.stringify({ systemMessage: message, suppressOutput: true }));
}

const mode = process.argv[2] ?? '';
const payload = readPayload();
const root = repoRoot(payload.cwd ?? process.cwd());
// A session that wandered into a checkout with no harness is none of this hook's business.
if (!hasHarness(root)) process.exit(0);

const config = loadConfig(root);
const state = stateDir(root);
if (!state) process.exit(0);
const sessions = join(state, 'sessions');
mkdirSync(sessions, { recursive: true });
const session = String(payload.session_id ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '_');
const baselineFile = join(sessions, `${session}.baseline`);
const attemptsFile = join(sessions, `${session}.attempts`);

if (mode === '--session-start') {
  // Write-if-absent: a resume or a compaction fires SessionStart again on the same id, and
  // must not erase the memory that this session has been changing code.
  if (!existsSync(baselineFile)) {
    const start = fingerprint(root);
    if (start) writeFileSync(baselineFile, `${start}\n`);
  }
  // core.hooksPath is local config, so a fresh clone doesn't have it.
  ensureHooksPath(root, config);
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  for (const name of readdirSync(sessions)) {
    const file = join(sessions, name);
    if (statSync(file).mtimeMs < cutoff) rmSync(file, { force: true });
  }
  // Stdout from SessionStart goes into the agent's context.
  const branch = currentBranch(root);
  if (branch && isProtected(branch, config)) {
    console.log(
      `You are on "${branch}", a protected branch. Before changing any file, read AGENTS.md and ` +
        `start the issue's own branch from ${config.branches.base}, named ` +
        `${config.branches.types.map((type) => `${type}/<ISSUE-ID>-<short-slug>`).join(' or ')}.`,
    );
  }
  process.exit(0);
}

if (mode === '--user-prompt') {
  rmSync(attemptsFile, { force: true });
  process.exit(0);
}

// CI and the git hooks hold the rules; the agent is never held at the end of a turn.
if (config.stopHook.mode === 'off') process.exit(0);

// --- gate 1: did this session change anything? ---------------------------------------------
const stamp = fingerprint(root);
if (stamp && existsSync(baselineFile)) {
  if (readFileSync(baselineFile, 'utf8').trim() === stamp) process.exit(0);
} else if (stamp && git(root, ['status', '--porcelain']).out === '') {
  // No baseline (the hook was installed mid-session): fall back to "is the tree dirty".
  process.exit(0);
}

// --- gate 2: has this exact tree already passed? -------------------------------------------
// A pass on this tree, or on one that differs only in docs, still holds.
const tier = ['full', 'fast'].includes(config.stopHook.mode) ? config.stopHook.mode : 'changed';
const accepted = tier === 'full' ? ['full'] : tier === 'fast' ? ['full', 'fast'] : ['full', 'changed'];
if (stamp && coveringPass(root, stamp, config.verify.docsOnly, matchesAny, accepted)) process.exit(0);

// --- gate 3: one verify per worktree at a time ---------------------------------------------
const lock = join(state, 'verify.lock');
function takeLock() {
  try {
    mkdirSync(lock);
  } catch {
    return false;
  }
  writeFileSync(join(lock, 'pid'), String(process.pid));
  return true;
}
function holderAlive() {
  try {
    process.kill(Number(readFileSync(join(lock, 'pid'), 'utf8')), 0);
    return true;
  } catch {
    return false;
  }
}
if (!takeLock()) {
  if (holderAlive()) {
    say(`verify: DID NOT RUN, another verify is already running in this worktree. ${UNVERIFIED}`);
    process.exit(0);
  }
  rmSync(lock, { recursive: true, force: true });
  if (!takeLock()) process.exit(0);
}
process.on('exit', () => rmSync(lock, { recursive: true, force: true }));

// --- the gate itself -----------------------------------------------------------------------
const run = spawnSync(process.execPath, [VERIFY, ...(tier === 'full' ? [] : [`--${tier}`])], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
});
const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
const log = join(sessions, `${session}.log`);
writeFileSync(log, output);

if (run.status === 0) {
  writeFileSync(attemptsFile, '0');
  say(`verify (${tier}): PASSED`);
  process.exit(0);
}

// --- the failure budget --------------------------------------------------------------------
const maxAttempts = config.stopHook.maxAttempts;
const attempts = Number.parseInt(existsSync(attemptsFile) ? readFileSync(attemptsFile, 'utf8') : '0', 10) || 0;
if (attempts >= maxAttempts) {
  say(`verify: FAILED again after blocking ${maxAttempts} times, so the session was allowed to stop. The work is not done. Reply to restore the gate. Full log: ${log}. ${UNVERIFIED}`);
  process.exit(0);
}

writeFileSync(attemptsFile, String(attempts + 1));
const failedLine = output.split('\n').find((line) => /: FAILED/.test(line) && !/^verify \(/.test(line)) ?? 'verify failed';
logDecision(root, { source: 'stop', decision: 'blocked', reason: failedLine });
const tail = output.trimEnd().split('\n').slice(-80).join('\n');
console.error(
  `verify: FAILED (attempt ${attempts + 1}/${maxAttempts}). The work is not done. ` +
    `Read the failure, fix the cause, and finish again. Never skip a test or lower a baseline to get past it. ` +
    `Full log: ${log}\n\n${tail}`,
);
process.exit(2);
