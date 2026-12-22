// What changed, for the tiers of verify and the checks that only judge new code.
//
//   baseRef      the branch work is compared with: origin/<base>, else <base>, else null
//   mergeBase    where this branch left it
//   changedFiles every path that differs from a commit (committed since, staged, unstaged,
//                untracked), or every file when there is nothing to compare with
//   newFiles     the paths a branch added since a commit: added, copied or renamed to, or
//                untracked. A deletion or an edit is not new
//   userVisibleCommits the feat and fix commits since a commit, by their first line
//   stagedFiles  what the next commit carries
//   addedLines   the line numbers each file gained, from `git diff -U0`
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';

const lines = (out) => (out ? out.split('\n').filter(Boolean) : []);
// Git lists a checkout nested in this one (an agent's worktree) as `dir/`: it isn't a file.
const zlist = (out) => out.split('\0').filter((path) => path && !path.endsWith('/'));

export function baseRef(root, config) {
  const base = config.branches.base;
  for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    if (git(root, ['rev-parse', '--verify', '-q', ref]).ok) return ref.replace(/^refs\/(remotes|heads)\//, '');
  }
  return null;
}

export function mergeBase(root, ref) {
  if (!ref) return null;
  const result = git(root, ['merge-base', 'HEAD', ref]);
  return result.ok ? result.out : null;
}

const untracked = (root) => zlist(git(root, ['ls-files', '--others', '--exclude-standard', '-z']).out);

export function changedFiles(root, since) {
  if (!since) return zlist(git(root, ['ls-files', '-co', '--exclude-standard', '-z']).out);
  const tracked = zlist(git(root, ['diff', '--name-only', '-z', since]).out);
  return [...new Set([...tracked, ...untracked(root)])].sort();
}

export function newFiles(root, since) {
  if (!since) return [];
  const added = zlist(git(root, ['diff', '--name-only', '-z', '-M', '--diff-filter=ACR', since]).out);
  return [...new Set([...added, ...untracked(root)])].sort();
}

// Conventional Commits: feat or fix, with an optional scope and `!`.
const USER_VISIBLE = /^(feat|fix)(\([^)]*\))?!?:\s/;

// The first lines of the commits since `since` that change what a user sees. Merge commits
// (a CI checkout of a pull request is one) don't count.
export function userVisibleCommits(root, since) {
  if (!since) return [];
  const log = git(root, ['log', '--no-merges', '--format=%s', `${since}..HEAD`]);
  return log.ok ? lines(log.out).filter((subject) => USER_VISIBLE.test(subject)) : [];
}

export function stagedFiles(root) {
  return zlist(git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).out);
}

// Map<path, Set<line>> of the lines added or changed. `since` null with `staged` false means
// "everything is new": every line of every listed file.
export function addedLines(root, { since = null, staged = false } = {}) {
  const added = new Map();
  if (!staged && !since) {
    for (const file of changedFiles(root, null)) {
      const path = join(root, file);
      // Git lists an untracked link to a folder (a shared node_modules) as one file.
      if (!existsSync(path) || !statSync(path).isFile()) continue;
      const count = readFileSync(path, 'utf8').split('\n').length;
      added.set(file, new Set(Array.from({ length: count }, (_, index) => index + 1)));
    }
    return added;
  }
  // Fixed prefixes and unquoted paths, whatever the user's git config says
  // (diff.mnemonicPrefix, diff.noprefix, core.quotePath); -M so a moved file's old lines
  // don't count as added.
  const diff = git(root, ['-c', 'core.quotePath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--diff-filter=ACMR', ...(staged ? ['--cached'] : [since])]);
  let file = null;
  // A `+++` line is a file header only between `diff --git` and the first hunk; inside a
  // hunk it is an added line that starts with "++".
  let inHeader = false;
  for (const line of lines(diff.out)) {
    if (line.startsWith('diff --git ')) {
      inHeader = true;
      file = null;
      continue;
    }
    if (inHeader && line.startsWith('+++ ')) {
      file = headerPath(line.slice(4));
      continue;
    }
    if (line.startsWith('@@')) inHeader = false;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && file) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      const set = added.get(file) ?? new Set();
      for (let n = start; n < start + count; n++) set.add(n);
      added.set(file, set);
    }
  }
  if (!staged) {
    for (const file of untracked(root)) {
      const path = join(root, file);
      // Git lists an untracked link to a folder (a shared node_modules) as one file.
      if (!existsSync(path) || !statSync(path).isFile()) continue;
      const count = readFileSync(path, 'utf8').split('\n').length;
      added.set(file, new Set(Array.from({ length: count }, (_, index) => index + 1)));
    }
  }
  return added;
}

// `b/src/a.ts`, `"b/odd\"name.ts"` or `/dev/null` (a deletion), with git's trailing tab
// after a name that has a space.
function headerPath(raw) {
  let path = raw.replace(/\t$/, '');
  if (path === '/dev/null') return null;
  if (path.startsWith('"') && path.endsWith('"')) path = JSON.parse(path);
  return path.startsWith('b/') ? path.slice(2) : path;
}

// The staged copy of a file, which is what the commit will carry.
export function stagedContent(root, file) {
  const result = git(root, ['show', `:${file}`]);
  return result.ok ? result.out : '';
}
