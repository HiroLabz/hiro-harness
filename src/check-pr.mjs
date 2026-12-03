#!/usr/bin/env node
// CI's check of the pull request itself, beside verify. CI is the authority: the hooks run
// on a developer's machine and can be skipped, this can't.
//
//   PR_TITLE, PR_HEAD_REF, PR_BASE_REF   from the pull_request event
//
//   - the head branch is <type>/<ISSUE-ID>-<slug> and targets the base branch
//   - the title follows the commit convention (it becomes the squash commit)
//   - with review.independentVerdict: the body's verdict is for this head's code
//   - the baseline exempts no more Playwright specs from screenshots than the base's
//     (the test counts are verify --check's, against the merge base)
//
// A promotion between protected branches (development to staging to main) carries commits
// that were already checked, so only the baseline rule applies to it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASELINE_FILE as BASELINE, loadConfig } from './lib/config.mjs';
import { git, repoRoot } from './lib/git.mjs';
import { sectionProblem } from './lib/verdict.mjs';
import { branchProblem, headerProblems, isProtected } from './lib/rules.mjs';

const root = repoRoot(process.cwd()) ?? process.cwd();
const config = loadConfig(root);
const { PR_TITLE: title = '', PR_HEAD_REF: head = '', PR_BASE_REF: base = '' } = process.env;
const problems = [];

// On a pull_request event the checkout is a merge commit, so the head comes from the event.
function prHead() {
  if (process.env.PR_HEAD_SHA) return process.env.PR_HEAD_SHA;
  try {
    const sha = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request?.head?.sha;
    if (sha) return sha;
  } catch {
    // Not on GitHub: the checkout is the head.
  }
  return 'HEAD';
}
const baseRef = (name) => (git(root, ['rev-parse', '--verify', '-q', `origin/${name}`]).ok ? `origin/${name}` : name);

if (config.error) problems.push(config.error);

if (!isProtected(head, config)) {
  const naming = branchProblem(head, config);
  if (naming) problems.push(naming);
  if (base !== config.branches.base) {
    problems.push(`A ${config.branches.types.join(' or ')} branch targets ${config.branches.base}, not ${base}.`);
  }
  problems.push(...headerProblems(title, config).map((problem) => `Title: ${problem}`));
  // Workflows written before 0.2 don't pass the body.
  if (config.review?.independentVerdict && process.env.PR_BODY !== undefined) {
    const unproven = sectionProblem(root, config, process.env.PR_BODY, { head: prHead(), base: baseRef(base) });
    if (unproven) problems.push(unproven);
  }
}

// The test counts are verify --check's to judge, against the merge base. What this checks
// is the one list in the baseline that only gets shorter.
const before = git(root, ['show', `origin/${base}:${BASELINE}`]);
if (before.ok && existsSync(join(root, BASELINE))) {
  try {
    const was = JSON.parse(before.out);
    const now = JSON.parse(readFileSync(join(root, BASELINE), 'utf8'));
    const LISTS = {
      screenshotExempt: 'exempts more Playwright specs from screenshots',
      axeExempt: 'exempts more Playwright specs from the axe check',
      routesExempt: 'exempts more routes from e2e coverage',
    };
    for (const [key, what] of Object.entries(LISTS)) {
      const added = (now[key] ?? []).filter((entry) => !(was[key] ?? []).includes(entry));
      if (added.length > 0) problems.push(`${BASELINE} ${what} than on ${base}: ${added.join(', ')}. The list only gets shorter: fix each one instead.`);
    }
  } catch (error) {
    problems.push(`${BASELINE} could not be compared with ${base}: ${error.message}`);
  }
}

if (problems.length > 0) {
  console.error(`PR check: FAILED\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  process.exit(1);
}
console.log('PR check: PASSED');
