#!/usr/bin/env node
// The git hooks, run by git itself for a person and for any agent harness. The wrappers in
// git-hooks/ call this with the hook's name.
//
//   pre-commit   no commits on a protected branch; the branch is <type>/<ISSUE-ID>-<slug>, or
//                one Claude Code made for an agent's worktree, which is never pushed
//   commit-msg   the message follows the commit convention, and carries the issue id
//                (added as a `Refs:` trailer from the branch name when it's missing)
//   pre-push     no pushes to a protected branch that already exists on the remote, and no
//                pushes of a branch whose name breaks the pattern; with verify.prePush,
//                the changed tier passes on the pushed commit, which must be checked out
//
// Protected branches change through pull requests. The first commit and the first push of
// a new repository are let through, so a project can be started.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { logDecision } from '../lib/decisions.mjs';
import { currentBranch, git, hasCommits, repoRoot, withoutGitHookEnv } from '../lib/git.mjs';
import { branchProblem, cleanMessage, commitProblems, findIssueId, isAgentBranch, isExemptHeader, isProtected, issueIdFromBranch } from '../lib/rules.mjs';

const VERIFY = join(dirname(fileURLToPath(import.meta.url)), '..', 'verify.mjs');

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

// The branch the main checkout is on: the task an agent's worktree works for.
function sessionBranch() {
  const first = git(root, ['worktree', 'list', '--porcelain']).out.split('\n\n')[0];
  return /^branch refs\/heads\/(.+)$/m.exec(first)?.[1] ?? '';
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
  const problem = isAgentBranch(branch) ? null : branchProblem(branch, config);
  if (problem) refuse([`${problem} Rename it: git branch -m <new-name>`]);
  // The staged tier on what this commit carries; with preCommit "changed", the changed tier
  // when the commit carries the whole working tree.
  if (config.verify.preCommit !== false) {
    let tier = ['--staged'];
    let env = process.env;
    let note = null;
    if (config.verify.preCommit === 'changed') {
      // Against the commit's own index (git commit -a and git commit <path> use a temporary one).
      const unstaged = git(root, ['diff', '--name-only']).out.split('\n');
      const untracked = git(root, ['ls-files', '-o', '--exclude-standard']).out.split('\n');
      const extra = [...unstaged, ...untracked].filter(Boolean);
      if (extra.length === 0) {
        tier = ['--changed', '--reuse'];
        env = withoutGitHookEnv(root);
      } else {
        const list = `${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ', …' : ''}`;
        note = `note: pre-commit checked only what this commit carries (the staged tier): ${list} ${extra.length === 1 ? 'is' : 'are'} not part of it. The changed tier runs when a commit carries the whole working tree, and in the Stop hook and CI.`;
      }
    }
    const result = spawnSync(process.execPath, [VERIFY, ...tier], { cwd: root, stdio: 'inherit', env });
    if (result.status !== 0) {
      logDecision(root, { source: 'pre-commit', decision: 'failed', reason: `verify ${tier[0]} failed` });
      console.error(`\npre-commit refused: verify ${tier[0]} failed (above). Fix it, stage the fix, and commit again.`);
      process.exit(1);
    }
    if (note) console.error(note);
  }
}

if (hook === 'commit-msg') {
  const file = hookArgs[0];
  const raw = readFileSync(file, 'utf8');
  const problems = commitProblems(raw, config);
  if (problems.length > 0) refuse(problems);

  const message = cleanMessage(raw);
  const exempt = isExemptHeader(message.split('\n')[0]) || !hasCommits(root);
  const wanted = config.issueRequired !== false;
  if (!exempt && !findIssueId(message, config)) {
    const branch = currentBranch(root);
    const id = issueIdFromBranch(branch, config) ?? (isAgentBranch(branch) ? issueIdFromBranch(sessionBranch(), config) : null);
    if (!id && !wanted) process.exit(0);
    if (!id && isAgentBranch(branch)) refuse(['The commit names no ClickUp task. End the message with a line naming it: "Refs: <ISSUE-ID>".']);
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

  // The changed tier on what is pushed: the working tree, which must be the pushed commit's.
  const pushing = lines.some((line) => !/^0+$/.test(line.split(' ')[1] ?? ''));
  if (config.verify.prePush && pushing) {
    const env = withoutGitHookEnv(root);
    const head = git(root, ['rev-parse', 'HEAD'], { env }).out;
    const elsewhere = lines.flatMap((line) => {
      const [localRef, localSha, remoteRef] = line.split(' ');
      if (/^0+$/.test(localSha ?? '')) return [];
      // An annotated tag is its own object: judge the commit it names.
      const commit = git(root, ['rev-parse', '--verify', '-q', `${localSha}^{commit}`], { env }).out;
      if (commit && commit === head) return [];
      // A tag on a commit the remote already has publishes no new code.
      if (commit && remoteRef.startsWith('refs/tags/')) {
        const unpublished = git(root, ['rev-list', '-1', commit, '--not', `--remotes=${hookArgs[0] ?? 'origin'}`], { env });
        if (unpublished.ok && unpublished.out === '') return [];
      }
      return [`pre-push verifies the commit that is checked out, and ${localRef.replace(/^refs\/(heads|tags)\//, '')} is at ${(commit || localSha).slice(0, 9)}, which is not it. Switch to that commit, then push it on its own.`];
    });
    if (elsewhere.length > 0) refuse(elsewhere);
    const dirty = git(root, ['status', '--porcelain', '--untracked-files=normal'], { env }).out.split('\n').filter(Boolean).map((line) => line.slice(3));
    if (dirty.length > 0) {
      const list = `${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', …' : ''}`;
      refuse([`pre-push verifies what you push, and the working tree holds more: ${list}. Commit it, or stash it (git stash -u), push, then git stash pop.`]);
    }
    const result = spawnSync(process.execPath, [VERIFY, '--changed', '--reuse'], { cwd: root, stdio: 'inherit', env });
    if (result.status !== 0) {
      logDecision(root, { source: 'pre-push', decision: 'failed', reason: 'verify --changed failed' });
      console.error('\npre-push refused: verify --changed failed (above). Fix it, commit the fix, and push again.');
      process.exit(1);
    }
  }
}
process.exit(0);
