// The check that stands between a branch and a pull request: did a full verify pass the
// tree this PR would carry? Returns every problem, each with the command that fixes it.
//
//   1. the branch is <type>/<ISSUE-ID>-<slug>
//   2. the tree is clean, so the fingerprint covers nothing the PR won't carry
//   3. HEAD is pushed to a remote branch of the same name
//   4. a full or changed verify passed this exact tree (or one that differs only in docs).
//      A --fast pass is never read here.
import { coveringPass, currentBranch, fingerprint, git, headSha } from './git.mjs';
import { matchesAny } from './glob.mjs';
import { script } from './config.mjs';
import { branchProblem } from './rules.mjs';

export function prProblems(root, config) {
  const problems = [];
  const branch = currentBranch(root);

  const naming = branch ? branchProblem(branch, config) : 'HEAD is detached: check out the issue\'s branch.';
  if (naming) problems.push(naming);

  const dirty = git(root, ['status', '--porcelain']).out;
  if (dirty) {
    const files = dirty.split('\n').slice(0, 10).map((line) => `    ${line}`).join('\n');
    problems.push(`The tree has uncommitted changes, which the PR would not carry:\n${files}\n  Commit them, then run \`${script(config, 'verify')}\`.`);
  }

  const head = headSha(root);
  const remotes = git(root, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes']).out.split('\n');
  const pushed = branch && remotes.some((line) => line.endsWith(`/${branch} ${head}`));
  if (!pushed) problems.push(`HEAD is not pushed. Run \`git push -u origin ${branch || '<branch>'}\`.`);

  const stamp = fingerprint(root);
  if (!stamp || !coveringPass(root, stamp, config.verify.docsOnly, matchesAny)) {
    problems.push(`No verify has passed this exact tree (a --fast pass does not count). Run \`${script(config, 'verify:changed')}\` or \`${script(config, 'verify')}\`, then try again.`);
  }
  return problems;
}
