#!/usr/bin/env node
// Opens the pull request that promotes one protected branch to the next. It never merges.
//
//   hiro-harness promote --from <branch> --to <branch> [--dry-run]
//
// The commits were checked when they reached the source branch, so there is no body to write
// and no new verdict. Refuses unless all of this holds:
//   - both are protected branches, and the target is further along: from branches.base
//     towards the first of branches.protected
//   - the source has commits the target lacks, and the target has none the source lacks
//     (the merge commits of earlier promotions aside)
//   - CI's "gate" check passed on the source's head
//   - no pull request for it is open
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { logDecision } from './lib/decisions.mjs';
import { git, repoRoot } from './lib/git.mjs';
import { headerProblems, isProtected } from './lib/rules.mjs';

const GATE = 'gate';
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const root = repoRoot(process.cwd());
if (!root) {
  console.error('Not inside a git checkout.');
  process.exit(1);
}
const config = loadConfig(root);

function refuse(reason) {
  logDecision(root, { source: 'promote', decision: 'refused', reason: reason.split('\n')[0] });
  console.error(`Refused: ${reason}`);
  process.exit(1);
}

function gh(...ghArgs) {
  const result = spawnSync('gh', ghArgs, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) refuse(`\`gh ${ghArgs.slice(0, 2).join(' ')}\` failed: ${(result.stderr ?? '').trim() || 'is gh installed and signed in (gh auth status)?'}`);
  return result.stdout;
}
function ghJson(...ghArgs) {
  const out = gh(...ghArgs);
  try {
    return JSON.parse(out);
  } catch {
    return refuse(`\`gh ${ghArgs.slice(0, 2).join(' ')}\` did not print JSON.`);
  }
}

if (config.error) refuse(config.error);
const from = option('--from');
const to = option('--to');
if (!from || !to || from.startsWith('--') || to.startsWith('--')) refuse('name both branches: promote --from <branch> --to <branch>.');

for (const name of [from, to]) {
  if (!isProtected(name, config)) refuse(`"${name}" is not a protected branch (${config.branches.protected.join(', ')}). An issue branch is opened with the \`pr\` script.`);
}
const order = [config.branches.base, ...config.branches.protected.filter((name) => name !== config.branches.base).reverse()];
if (order.indexOf(from) >= order.indexOf(to)) refuse(`${from} to ${to} is the wrong direction. Promotion goes ${order.join(' → ')}.`);

for (const name of [from, to]) {
  if (!git(root, ['fetch', '-q', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`]).ok) refuse(`origin has no branch "${name}", or it could not be fetched.`);
}
const source = `refs/remotes/origin/${from}`;
const target = `refs/remotes/origin/${to}`;
const head = git(root, ['rev-parse', source]).out;
const log = (range) => git(root, ['log', '--no-merges', '--format=- %h %s', range]).out;

const only = log(`${source}..${target}`);
if (only) refuse(`${to} has commits ${from} lacks. Bring them to ${from} first:\n${only}`);
if (git(root, ['diff', '--quiet', target, source]).ok) refuse(`there is nothing to promote: ${from} and ${to} have the same files.`);
const commits = log(`${target}..${source}`);
if (!commits) refuse(`there is nothing to promote: ${from} has no commits ${to} lacks.`);

// Only GitHub Actions' own check counts, and every run of it on this commit has to have passed.
const checks = (ghJson('api', `repos/{owner}/{repo}/commits/${head}/check-runs?check_name=${GATE}&filter=latest&per_page=100`).check_runs ?? []).filter((check) => check.name === GATE && check.app?.slug === 'github-actions');
if (checks.length === 0) refuse(`CI has no "${GATE}" check on ${from} (${head.slice(0, 9)}).`);
for (const check of checks) {
  const state = check.status === 'completed' ? check.conclusion : check.status;
  if (state !== 'success') refuse(`"${GATE}" is ${state} on ${from} (${head.slice(0, 9)}). Promote when it has passed.`);
}

const open = ghJson('pr', 'list', '--base', to, '--head', from, '--state', 'open', '--json', 'url');
if (open.length > 0) refuse(`a pull request from ${from} to ${to} is already open: ${open[0].url}`);

const title = `chore: promote ${from} to ${to}`;
const badTitle = headerProblems(title, config);
if (badTitle.length > 0) refuse(badTitle.join(' '));
const body = `## What this promotes

${commits}

## Verification

CI's \`${GATE}\` passed on ${head}, the head of ${from}.

Merge it with a merge commit. A squash would leave the two branches with different histories, and the next promotion would be refused.
`;

if (args.includes('--dry-run')) {
  console.log(`${title}\n\n${body}`);
  process.exit(0);
}
const file = join(mkdtempSync(join(tmpdir(), 'harness-promote-')), 'body.md');
writeFileSync(file, body);
console.log(gh('pr', 'create', '--base', to, '--head', from, '--title', title, '--body-file', file).trim());
console.log('\nNext: wait for its own gate check. A person merges it, with a merge commit.');
