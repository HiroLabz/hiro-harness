#!/usr/bin/env node
// verify: the one command that decides whether work is done. Exit 0 or it isn't.
//
//   hiro-harness verify                       the full gate (what CI runs, with --check)
//   hiro-harness verify --changed [--base R]  what this branch changed: the Stop hook's tier,
//                                              and enough for a PR. CI still runs the full gate
//   hiro-harness verify --staged              what the next commit carries: the pre-commit tier
//   hiro-harness verify --fast                the full gate minus the full-tier steps
//   hiro-harness verify --check               CI: never writes the baseline
//   hiro-harness verify --allow-drop "<why>"  a person lowering the test baseline, with the
//                                              reason recorded in the file
//
// In order, stopping at the first failure:
//   1. no skipped or focused test without a recorded reason
//   2. with e2e.requireScreenshots on: every Playwright spec captures a screenshot, except
//      the ones listed in the baseline from before the harness was adopted
//   3. the test ratchet: test files and test cases are never below the base branch's
//   4. the steps in harness.config.json. --changed skips the full-tier ones and the ones
//      whose `paths` match no changed file, and runs a step's `changed` command (with
//      {files}) when it has one. A change to a fullRunTriggers file makes it a full run; a
//      change only to docsOnly files runs no step. --staged runs only steps with `staged`.
//
// A green run records the tree's fingerprint in the git dir, per mode. The Stop hook and
// pr.mjs read that record, so "verify passed" always means "passed this exact tree".
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASELINE_FILE as BASELINE, CONFIG_FILE, loadConfig, script } from './lib/config.mjs';
import { addedLines, baseRef, changedFiles, mergeBase, stagedContent, stagedFiles } from './lib/changes.mjs';
import { commentProblems, commentsMessage } from './lib/comments.mjs';
import { uncoveredChangedLines } from './lib/coverage.mjs';
import { changedBetween, fingerprint, git, recordPass, repoRoot } from './lib/git.mjs';
import { matchesAny } from './lib/glob.mjs';
import { isTestFile, scanTests, scanTestsAt, unexplainedSkips } from './lib/tests-scan.mjs';
import { appChangesWithoutSpec, E2E_WAIVER, routeCoverage, usesRouteHelpers } from './lib/e2e-coverage.mjs';

const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const staged = args.includes('--staged');
const changed = args.includes('--changed');
const fast = args.includes('--fast');
const check = args.includes('--check');
const dropIndex = args.indexOf('--allow-drop');
const dropReason = dropIndex >= 0 ? (args[dropIndex + 1] ?? '').trim() : null;
let mode = staged ? 'staged' : changed ? 'changed' : fast ? 'fast' : 'full';

const root = repoRoot(process.cwd()) ?? process.cwd();
const started = Date.now();
// How many configured steps ran, so coverage is only judged after a step that could write it.
let stepsRun = 0;
const config = loadConfig(root);
const summary = [];
let label = '';

function finish(ok) {
  summary.push(`verify (${changed ? 'changed' : mode}): ${ok ? 'PASSED' : 'FAILED'}${ok && label ? ` (${label})` : ''}`);
  console.log(`\n${summary.join('\n')}`);
  process.exit(ok ? 0 : 1);
}

function fail(name, message) {
  summary.push(`${name}: FAILED`);
  console.error(`\n${name}: FAILED\n${message}`);
  finish(false);
}

if (config.error) fail('config', config.error);
if (dropIndex >= 0 && !dropReason) fail('ratchet', '--allow-drop needs the reason: --allow-drop "<why>".');
if ([staged, changed, fast].filter(Boolean).length > 1) fail('verify', 'Use one of --changed, --staged and --fast.');

// --- the staged tier: what the next commit carries -----------------------------------------
if (staged) {
  const files = stagedFiles(root);
  const skips = files
    .filter((file) => isTestFile(file, config))
    .flatMap((file) => unexplainedSkips(stagedContent(root, file), file).map((skip) => ({ file, ...skip })));
  if (skips.length > 0) {
    fail('skipped tests', `${skips.map((skip) => `  ${skip.file}:${skip.line}  ${skip.text}`).join('\n')}\n\nA skipped or focused test is not a passing test. Make it pass, or delete the skip. If a person has decided it stays, the line above it records why: // harness-allow: <reason> (# in Python)`);
  }
  summary.push(`skipped tests: PASSED (${files.length} staged files)`);
  if (config.checks.comments !== false) {
    const problems = commentProblems(addedLines(root, { staged: true }), (file) => stagedContent(root, file));
    if (problems.length > 0) fail('comments', commentsMessage(problems));
    summary.push('comments: PASSED (added lines)');
  }
  runSteps((config.verify.steps ?? []).filter((step) => step.staged), files, 'staged');
  finish(true);
}

// --- what changed ----------------------------------------------------------------------------
// `since` is where this branch left its base: the comments and coverage rules judge only
// what was added after it, in every tier.
let changedList = null;
const since = mergeBase(root, option('--base') ?? baseRef(root, config));
if (changed) {
  if (!since) summary.push(`note: no base branch "${option('--base') ?? config.branches.base}" to compare with, so every file counts as changed`);
  changedList = changedFiles(root, since);
  // With nothing to compare with, every committed file counts as changed, and that list
  // always holds a trigger. Judge the triggers on what is uncommitted instead.
  const hasHead = git(root, ['rev-parse', '--verify', '-q', 'HEAD']).ok;
  const triggerSource = since ? changedList : hasHead ? changedFiles(root, 'HEAD') : [];
  const trigger = triggerSource.find((file) => matchesAny(file, config.verify.fullRunTriggers));
  if (trigger) {
    summary.push(`note: ${trigger} changed, so this is a full run`);
    mode = 'full';
    changedList = null;
  }
}

// --- 1. skipped tests ----------------------------------------------------------------------
const scan = scanTests(root, config);
if (scan.skips.length > 0) {
  const list = scan.skips.map((skip) => `  ${skip.file}:${skip.line}  ${skip.text}`).join('\n');
  fail(
    'skipped tests',
    `${list}\n\nA skipped or focused test is not a passing test. Make it pass, or delete the skip. ` +
      'If a person has decided it stays, the line above it records why: // harness-allow: <reason> (# in Python)',
  );
}
summary.push('skipped tests: PASSED (none without a recorded reason)');

// --- comments on added lines --------------------------------------------------------------
const added = since ? addedLines(root, { since }) : null;
if (config.checks.comments !== false) {
  if (!added) summary.push('comments: skipped (no base branch to tell added lines from old ones)');
  else {
    const problems = commentProblems(added, (file) => readFileSync(join(root, file), 'utf8'));
    if (problems.length > 0) fail('comments', commentsMessage(problems));
    summary.push('comments: PASSED (added lines)');
  }
}

// --- the baseline --------------------------------------------------------------------------
// harness.baseline.json holds what a person decided: the recorded drops and the specs
// exempt from screenshots. The counts are never stored; they are measured at the base.
const baselinePath = join(root, BASELINE);
const counts = { testFiles: scan.testFiles, testCases: scan.testCases };
let baseline = null;
if (existsSync(baselinePath)) {
  try {
    baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  } catch (error) {
    fail('ratchet', `${BASELINE} is not valid JSON: ${error.message}`);
  }
}

function writeBaseline(next) {
  const { testFiles, testCases, ...kept } = next;
  writeFileSync(baselinePath, `${JSON.stringify(kept, null, 2)}\n`);
}

// --- 2. browser proof ----------------------------------------------------------------------
// Specs that had no screenshot when the harness was adopted are listed in the baseline and
// left alone. Every other spec must capture one, and the list only ever gets shorter.
const exemptBefore = baseline?.screenshotExempt ?? [];
const exempt = exemptBefore.filter((file) => scan.withoutScreenshot.includes(file));
const tightened = exempt.length < exemptBefore.length;
const exemptKey = baseline?.screenshotExempt ? { screenshotExempt: exempt } : {};
if (config.e2e.requireScreenshots) {
  const missing = scan.withoutScreenshot.filter((file) => !exempt.includes(file));
  if (missing.length > 0) {
    fail(
      'screenshots',
      `${missing.map((file) => `  ${file}`).join('\n')}\n\n` +
        'Each Playwright spec captures a screenshot at the moment its acceptance criterion is met:\n' +
        `  await page.screenshot({ path: '${config.e2e.screenshotDir}/<ISSUE-ID>/<what-it-shows>.png', fullPage: true });\n` +
        'A spec with nothing to show (an API-only check) records why: // harness-allow-no-screenshot: <reason>',
    );
  }
  const older = exempt.length > 0 ? `; ${exempt.length} older specs are exempt in ${BASELINE}` : '';
  summary.push(`screenshots: PASSED (${scan.browserSpecs - exempt.length} of ${scan.browserSpecs} Playwright specs capture one${older})`);
}

// --- 2b. accessibility --------------------------------------------------------------------
// A spec that captures a screenshot runs an axe check at the same moment. Specs from before
// the rule are listed in the baseline, and the list only gets shorter.
const axeBefore = baseline?.axeExempt ?? [];
const axeExempt = axeBefore.filter((file) => scan.withoutAxe.includes(file));
if (config.e2e.requireAxe) {
  const missing = scan.withoutAxe.filter((file) => !axeExempt.includes(file));
  if (missing.length > 0) {
    fail(
      'accessibility',
      `${missing.map((file) => `  ${file}`).join('\n')}\n\n` +
        'Each spec that captures a screenshot checks the same screen with axe (@axe-core/playwright):\n' +
        "  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();\n" +
        '  expect(results.violations).toEqual([]);\n' +
        'The e2e-tests skill shows the fixture. A screen axe cannot judge records why: // harness-allow-no-axe: <reason>',
    );
  }
  const older = axeExempt.length > 0 ? `; ${axeExempt.length} older specs are exempt in ${BASELINE}` : '';
  summary.push(`accessibility: PASSED (every spec with a screenshot runs axe${older})`);
}

// --- 2c. every route has a spec -------------------------------------------------------------
const routesBefore = baseline?.routesExempt ?? [];
let routesExempt = routesBefore;
if (config.e2e.pageRoutes || config.e2e.apiRoutesCommand) {
  const coverage = routeCoverage(root, config);
  if (coverage.error) {
    fail('e2e routes', coverage.helpersError
      ? `${coverage.error}\n\nThe route helpers come from the modules in e2e.routeHelpers in ${CONFIG_FILE}. Fix the module so Node can import it (22.18 or later reads TypeScript), or the setting.`
      : `${coverage.error}\n\nThe API's routes come from e2e.apiRoutesCommand in ${CONFIG_FILE}. Fix the app so it imports, or the command.`);
  }
  routesExempt = routesBefore.filter((route) => coverage.missing.includes(route));
  const missing = coverage.missing.filter((route) => !routesExempt.includes(route));
  if (missing.length > 0) {
    fail(
      'e2e routes',
      `${missing.map((route) => `  ${route}`).join('\n')}\n\n` +
        'No e2e spec visits these routes. Add or extend a spec under e2e/ that uses each one the way a user ' +
        "or a client does: page.goto('/route') for a page, request.get(`${API_URL}/path`) for the API. " +
        (usesRouteHelpers(config) ? 'A call to a route helper from e2e.routeHelpers (page.goto(routes.x())) counts too. ' : '') +
        'A dynamic segment matches any value. The e2e-tests skill says how.',
    );
  }
  const older = routesExempt.length > 0 ? `; ${routesExempt.length} older routes are exempt in ${BASELINE}` : '';
  summary.push(`e2e routes: PASSED (${coverage.counted.page} pages, ${coverage.counted.api} API paths, each visited by a spec${older})`);
}

// --- 2d. app changes come with spec changes -------------------------------------------------
if (config.e2e.requireSpecUpdate) {
  if (!since) summary.push('e2e spec update: skipped (no base branch to compare with)');
  else {
    const { app, waived } = appChangesWithoutSpec(root, config, changedFiles(root, since), since);
    if (app.length > 0) {
      fail(
        'e2e spec update',
        `${app.slice(0, 15).map((file) => `  ${file}`).join('\n')}${app.length > 15 ? `\n  … and ${app.length - 15} more` : ''}\n\n` +
          'This branch changes app code and no e2e spec. Add or update the spec that proves the change under e2e/: ' +
          'a renamed label, a new field, a changed response all change what a spec must check. ' +
          `If a person decides the change needs none (a refactor nobody can see), they add a commit with the trailer \`${E2E_WAIVER}: <reason>\`. That is a person's decision, never an agent's.`,
      );
    }
    summary.push(`e2e spec update: PASSED (${waived ? `waived: ${waived}` : 'app changes come with spec changes'})`);
  }
}

// --- 3. the test ratchet -------------------------------------------------------------------
// The bar is the count where this branch left its base: a branch may add tests, never lose
// them, unless a person recorded why on this branch (--allow-drop).
const ratchetRef = option('--base') ?? baseRef(root, config);
const ratchetBase = mergeBase(root, ratchetRef);
const bar = ratchetBase ? scanTestsAt(root, config, ratchetBase) : null;
const baseDrops = (() => {
  if (!ratchetBase) return 0;
  const shown = git(root, ['show', `${ratchetBase}:${BASELINE}`]);
  try {
    return shown.ok ? (JSON.parse(shown.out).drops ?? []).length : 0;
  } catch {
    return 0;
  }
})();
const recordedDrop = (baseline?.drops ?? []).length > baseDrops;
if (!bar) {
  summary.push(`ratchet: PASSED (no base branch to compare with; ${counts.testFiles} files, ${counts.testCases} cases)`);
} else {
  const fell = ['testFiles', 'testCases'].filter((key) => counts[key] < bar[key]);
  if (fell.length > 0 && dropReason) {
    if (check) fail('ratchet', '--allow-drop cannot be combined with --check.');
    const drops = [...(baseline?.drops ?? []), { date: new Date().toISOString().slice(0, 10), base: ratchetBase, from: bar, to: counts, reason: dropReason }];
    baseline = { ...(baseline ?? {}), drops };
    writeBaseline(baseline);
    summary.push(`ratchet: PASSED (drop recorded: ${dropReason}; commit ${BASELINE})`);
  } else if (fell.length > 0 && !recordedDrop) {
    const detail = fell.map((key) => `  ${key}: ${bar[key]} on ${ratchetRef}, ${counts[key]} now`).join('\n');
    fail(
      'ratchet',
      `${detail}\n\nTests were removed. Restore them, or replace them with tests that cover the same behaviour. ` +
        'Lowering the bar is a person\'s decision, never an agent\'s: stop and report the numbers and the reason. ' +
        `A person records it with \`${script(config, 'verify', '--allow-drop "<reason>"')}\`.`,
    );
  } else {
    const note = fell.length > 0 ? `, below ${ratchetRef} by a recorded drop` : `; ${ratchetRef} has ${bar.testFiles} files, ${bar.testCases} cases`;
    summary.push(`ratchet: PASSED (${counts.testFiles} files, ${counts.testCases} cases${note})`);
  }
}
// A spec that now captures a screenshot or runs axe, and a route that now has a spec, leave
// the exemptions for good.
const axeTightened = axeExempt.length < axeBefore.length;
const routesTightened = routesExempt.length < routesBefore.length;
if ((tightened || axeTightened || routesTightened) && !check) {
  writeBaseline({
    ...baseline,
    ...exemptKey,
    ...(baseline?.axeExempt && { axeExempt }),
    ...(baseline?.routesExempt && { routesExempt }),
  });
  summary.push(`exemptions: ${exempt.length + axeExempt.length + routesExempt.length} left; ${BASELINE} updated, commit it`);
}

// --- 4. the configured steps ---------------------------------------------------------------
const steps = config.verify.steps ?? [];
if (steps.length === 0) {
  fail('steps', `${CONFIG_FILE} has no verify.steps. A gate that runs nothing can't fail, so it proves nothing.`);
}

// Taken after the baseline is written, so a recorded drop is part of the tree that passed.
const startStamp = fingerprint(root);

if (changedList && changedList.every((file) => matchesAny(file, config.verify.docsOnly))) {
  label = 'docs only';
  summary.push('steps: skipped (only docs changed)');
} else {
  runSteps(steps, changedList, mode);
  checkCoverage();
}

// --- record the pass -----------------------------------------------------------------------
const endStamp = fingerprint(root);
if (startStamp && endStamp === startStamp) {
  // A --changed run that a trigger file escalated is recorded as the full pass it was.
  recordPass(root, startStamp, [...summary, `verify (${changed ? 'changed' : mode}): PASSED`], mode);
} else if (startStamp && endStamp && git(root, ['rev-parse', '--git-dir']).ok) {
  const moved = changedBetween(root, startStamp, endStamp).slice(0, 10).join(', ');
  summary.push(
    `note: the run itself changed files (${moved}), so this pass is not recorded for the Stop hook or a PR. ` +
      'Add build output to .gitignore, or commit generated files, then run verify again.',
  );
}
finish(true);

// Changed-line coverage, from the report the test steps just wrote.
function checkCoverage() {
  if (!config.coverage.changedLines || mode === 'fast') return;
  if (stepsRun === 0) {
    summary.push('changed-line coverage: skipped (no step ran)');
    return;
  }
  if (!added) {
    summary.push('changed-line coverage: skipped (no base branch to tell added lines from old ones)');
    return;
  }
  const reportPath = join(root, config.coverage.report);
  if (!existsSync(reportPath) || statSync(reportPath).mtimeMs < started - 1000) {
    fail('changed-line coverage', `the test steps did not write ${config.coverage.report} during this run. Turn on the JSON coverage reporter in the test step (vitest: --coverage --coverage.reporter=json; jest: --coverage --coverageReporters=json), or set coverage.report in ${CONFIG_FILE}.`);
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    fail('changed-line coverage', `${config.coverage.report} is not valid JSON: ${error.message}`);
  }
  const uncovered = uncoveredChangedLines(report, added, root);
  if (uncovered.length > 0) {
    const list = uncovered.slice(0, 20).map((item) => `  ${item.file}:${item.line} (${item.kind})`).join('\n');
    const more = uncovered.length > 20 ? `\n  ... and ${uncovered.length - 20} more` : '';
    fail('changed-line coverage', `${list}${more}\n\nThese added lines never ran under the tests. Write the test that runs them, with an assertion on what they do. If a line can't run in a test, it may not need to exist.`);
  }
  summary.push('changed-line coverage: PASSED (every added line ran under the tests)');
}

// Runs the steps for a tier. `files` is the changed or staged list, or null for "all".
function runSteps(list, files, tier) {
  for (const step of list) {
    const scoped = files && step.paths ? files.filter((file) => matchesAny(file, step.paths)) : files;
    if (tier === 'fast' && step.tier === 'full') {
      summary.push(`${step.name}: skipped (--fast)`);
      continue;
    }
    if (tier === 'changed' && step.tier === 'full') {
      summary.push(`${step.name}: skipped (full tier)`);
      continue;
    }
    if (files && (step.paths || tier === 'staged') && scoped.length === 0) {
      summary.push(`${step.name}: skipped (no changed file matches)`);
      continue;
    }
    const template = tier === 'staged' ? step.staged : tier === 'changed' ? step.changed : null;
    const present = (scoped ?? []).filter((file) => existsSync(join(root, file)));
    // A step's file list holds files that exist; with only deletions it runs in full.
    const command = template && present.length > 0 ? template.replaceAll('{files}', present.map(quote).join(' ')) : step.run;
    console.log(`\n--- ${step.name}: ${command}`);
    const started = Date.now();
    const result = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit', env: { CI: '1', ...process.env } });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.status !== 0) {
      summary.push(`${step.name}: FAILED (${seconds}s) \`${command}\``);
      finish(false);
    }
    summary.push(`${step.name}: PASSED (${seconds}s)`);
    stepsRun++;
  }
}

function quote(file) {
  return /^[\w./@:+-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`;
}
