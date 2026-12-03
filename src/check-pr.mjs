#!/usr/bin/env node
// CI's check of the pull request itself, beside verify. CI is the authority: the hooks run
// on a developer's machine and can be skipped, this can't.
//
//   PR_TITLE, PR_HEAD_REF, PR_BASE_REF   from the pull_request event
//
//   - the head branch is <type>/<ISSUE-ID>-<slug> and targets the base branch
//   - the title follows the commit convention (it becomes the squash commit)
//   - the baseline exempts no more Playwright specs from screenshots than the base's
//     (the test counts are verify --check's, against the merge base)
//
// A promotion between protected branches (development to staging to main) carries commits
// that were already checked, so only the baseline rule applies to it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASELINE_FILE as BASELINE, loadConfig } from './lib/config.mjs';
import { git, repoRoot } from './lib/git.mjs';
import { HEADING } from './lib/verdict.mjs';
import { branchProblem, headerProblems, isProtected } from './lib/rules.mjs';

const root = repoRoot(process.cwd()) ?? process.cwd();
const config = loadConfig(root);
const { PR_TITLE: title = '', PR_HEAD_REF: head = '', PR_BASE_REF: base = '' } = process.env;
const problems = [];

if (config.error) problems.push(config.error);

if (!isProtected(head, config)) {
  const naming = branchProblem(head, config);
  if (naming) problems.push(naming);
  if (base !== config.branches.base) {
    problems.push(`A ${config.branches.types.join(' or ')} branch targets ${config.branches.base}, not ${base}.`);
  }
  problems.push(...headerProblems(title, config).map((problem) => `Title: ${problem}`));
  // Workflows written before 0.2 don't pass the body. That the verdict is for this head is
  // the `pr` command's to hold: the body in the event is from before a push.
  if (config.review?.independentVerdict && process.env.PR_BODY !== undefined) {
    const section = new RegExp(`^## ${HEADING}\\s+(\\*\\*PASS(?:\\+NOTES)?\\*\\* on [0-9a-f]{40}|Not applicable: this branch changes only docs)`, 'm');
    if (!section.test(process.env.PR_BODY.replace(/\r/g, ''))) problems.push(`The body has no passing "## ${HEADING}" section. Open the PR with the \`pr\` script, which writes it.`);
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
