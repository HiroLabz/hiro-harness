#!/usr/bin/env node
// The git hooks, run by git itself for a person and for any agent harness. The wrappers in
// git-hooks/ call this with the hook's name.
//
//   pre-commit   no commits on a protected branch; the branch is <type>/<ISSUE-ID>-<slug>
//   commit-msg   the message follows the commit convention, and carries the issue id
//                (added as a `Refs:` trailer from the branch name when it's missing)
//   pre-push     no pushes to a protected branch that already exists on the remote, and no
//                pushes of a branch whose name breaks the pattern
//
// Protected branches change through pull requests. The first commit and the first push of
// a new repository are let through, so a project can be started.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { logDecision } from '../lib/decisions.mjs';
import { currentBranch, git, hasCommits, repoRoot } from '../lib/git.mjs';
import { branchProblem, cleanMessage, commitProblems, findIssueId, isExemptHeader, isProtected, issueIdFromBranch } from '../lib/rules.mjs';

const [hook, ...hookArgs] = process.argv.slice(2);
const root = repoRoot(process.cwd());
if (!root) process.exit(0);
const config = loadConfig(root);

function refuse(problems) {
  for (const problem of problems) logDecision(root, { source: hook, decision: 'refused', reason: problem });
  console.error(`\n${hook} refused:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\n\nThe rules are in AGENTS.md, "Branches" and "Commits".`);
  process.exit(1);
}

function midOperation() {
  const dir = git(root, ['rev-parse', '--absolute-git-dir']).out;
  return ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((name) => existsSync(join(dir, name)));
}

function startBranchHint() {
  const { base, types } = config.branches;
  return `Start the issue's branch from ${base}: git switch -c ${types[0]}/<ISSUE-ID>-<short-slug> origin/${base}`;
}

if (hook === 'pre-commit') {
  const branch = currentBranch(root);
  // Detached (a rebase), mid-merge, or the repository's very first commit.
  if (!branch || midOperation() || !hasCommits(root)) process.exit(0);
  if (isProtected(branch, config)) {
    refuse([`"${branch}" is a protected branch: it changes through pull requests, never a direct commit. ${startBranchHint()}`]);
  }
  const problem = branchProblem(branch, config);
  if (problem) refuse([`${problem} Rename it: git branch -m <new-name>`]);
  // The staged tier: quick checks on what this commit carries.
  if (config.verify.preCommit !== false) {
    const verify = join(dirname(fileURLToPath(import.meta.url)), '..', 'verify.mjs');
    const result = spawnSync(process.execPath, [verify, '--staged'], { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) {
      logDecision(root, { source: 'pre-commit', decision: 'failed', reason: 'verify --staged failed' });
      console.error('\npre-commit refused: verify --staged failed (above). Fix it, stage the fix, and commit again.');
      process.exit(1);
    }
  }
}

if (hook === 'commit-msg') {
  const file = hookArgs[0];
  const raw = readFileSync(file, 'utf8');
  const problems = commitProblems(raw, config);
  if (problems.length > 0) refuse(problems);

  const message = cleanMessage(raw);
  const exempt = isExemptHeader(message.split('\n')[0]) || !hasCommits(root);
  if (!exempt && !findIssueId(message, config)) {
    const id = issueIdFromBranch(currentBranch(root), config);
    if (!id) refuse([`The commit names no ClickUp task, and the branch has no issue id to take it from. ${startBranchHint()}`]);
    git(root, ['interpret-trailers', '--in-place', '--trailer', `Refs: ${id}`, file]);
  }
}

if (hook === 'pre-push') {
  const problems = [];
  const lines = readFileSync(0, 'utf8').split('\n').filter(Boolean);
  for (const line of lines) {
    const [, localSha, remoteRef, remoteSha] = line.split(' ');
    if (!remoteRef?.startsWith('refs/heads/')) continue;
    const branch = remoteRef.slice('refs/heads/'.length);
    const creating = /^0+$/.test(remoteSha ?? '');
    const deleting = /^0+$/.test(localSha ?? '');
    if (isProtected(branch, config)) {
      if (!creating || deleting) {
        problems.push(`"${branch}" is a protected branch: it changes through pull requests, never a direct push.`);
      }
    } else if (!deleting) {
      const problem = branchProblem(branch, config);
      if (problem) problems.push(problem);
    }
  }
  if (problems.length > 0) refuse(problems);
}
process.exit(0);
