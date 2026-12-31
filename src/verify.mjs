#!/usr/bin/env node
// verify: the one command that decides whether work is done. Exit 0 or it isn't.
//
//   hiro-harness verify                       the full gate (what CI runs, with --check)
//   hiro-harness verify --changed [--base R]  what this branch changed: the Stop hook's tier,
//                                              and enough for a PR. CI still runs the full gate
//   hiro-harness verify --staged              what the next commit carries: the pre-commit tier
//   hiro-harness verify --fast                the full gate minus the full-tier steps
//   hiro-harness verify --check               CI: never writes the baseline
//   hiro-harness verify --keep-going          runs every step even after one failed
//   hiro-harness verify --allow-drop "<why>"  a person lowering the test baseline, with the
//                                              reason recorded in the file
//
// In order. Checks 1 to 3 all report before the run stops; the steps stop at the first failure:
//   1. no skipped or focused test without a recorded reason; no retry in a test runner's
//      config, a test, a script or a step (checks.retries); no TODO on an added line, or
//      in any file (checks.markers "all"); no merged migration edited (checks.migrations);
//      the verify-app feature map is indexed, complete and names files that exist; with
//      featureMap.require, every new screen has a recipe and, on a feat or fix branch, the
//      recipes it touched are updated; with changelog.file, a feat or fix branch adds a changelog entry
//   2. with e2e.requireScreenshots on: every Playwright spec captures a screenshot, except
//      the ones listed in the baseline from before the harness was adopted
//   3. the ratchet: test files and test cases are never below the base branch's; no file
//      over checks.maxLines unless it was before, and then no bigger; the figures turned on
//      under `ratchet` (suppressions, budgets, duplication; coverage after the steps) no
//      worse than the baseline's. With --check, the baseline itself was not loosened.
//   4. the steps in harness.config.json. --changed skips the full-tier ones and the ones
//      whose `paths` match no changed file, and runs a step's `changed` command (with
//      {files}) when it has one. A fullRunTriggers file (none by default) makes it a full run; a
//      change only to docsOnly files runs no step. --staged runs only steps with `staged`.
//
// A green run records the tree's fingerprint in the git dir, per mode. The Stop hook and
// pr.mjs read that record, so "verify passed" always means "passed this exact tree".
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { excludeAgentWorktrees } from './lib/hooks-path.mjs';
import { join } from 'node:path';
import { BASELINE_FILE as BASELINE, CONFIG_FILE, loadConfig, script } from './lib/config.mjs';
import { addedLines, baseRef, changedFiles, mergeBase, newFiles, stagedContent, stagedFiles, userVisibleCommits } from './lib/changes.mjs';
import { changelogCheck } from './lib/changelog.mjs';
import { baselineLoosened } from './lib/baseline.mjs';
import { commentProblems, commentsMessage, markerProblems } from './lib/comments.mjs';
import { featureMap, recipeProblems, recipesTouching } from './lib/feature-map.mjs';
import { uncoveredChangedLines } from './lib/coverage.mjs';
import { failureBlock, testsRun } from './lib/failures.mjs';
import { budgets, compareFigures, coverageFigures, duplication, figuresMessage, loadTypeScript, ratchetSettings, suppressions } from './lib/figures.mjs';
import { MIGRATIONS_MESSAGE, migrationProblems } from './lib/migrations.mjs';
import { maxLinesCheck, maxLinesMessage, maxLinesSetting } from './lib/size.mjs';
import { projectFiles, readSource } from './lib/source.mjs';
import { changedBetween, coveringPass, currentBranch, fingerprint, git, recordPass, repoRoot, stateDir, takeVerifyLock } from './lib/git.mjs';
import { matchesAny } from './lib/glob.mjs';
import { isRunnerConfig, RETRIES_MESSAGE, retryProblems } from './lib/retries.mjs';
import { issueIdFromBranch } from './lib/rules.mjs';
import { isTestFile, scanTests, scanTestsAt, unexplainedSkips } from './lib/tests-scan.mjs';
import { appChangesWithoutSpec, E2E_WAIVER, routeCoverage, usesRouteHelpers } from './lib/e2e-coverage.mjs';

// verify relays its steps' output and then exits; on a pipe, stdout is asynchronous and
// process.exit would drop what is still queued, the summary line included.
for (const stream of [process.stdout, process.stderr]) stream._handle?.setBlocking?.(true);

const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const staged = args.includes('--staged');
const changed = args.includes('--changed');
const fast = args.includes('--fast');
const check = args.includes('--check');
// The git hooks pass --reuse: a tree that already passed this tier against this base (the
// Stop hook ran it a minute ago) runs only the checks its commits, name and docs can change.
// Never in CI, with --check or --allow-drop.
const reuse = args.includes('--reuse');
const dropIndex = args.indexOf('--allow-drop');
const dropReason = dropIndex >= 0 ? (args[dropIndex + 1] ?? '').trim() : null;
let mode = staged ? 'staged' : changed ? 'changed' : fast ? 'fast' : 'full';

const root = repoRoot(process.cwd()) ?? process.cwd();
excludeAgentWorktrees(root);
const started = Date.now();
// How many configured steps ran, so coverage is only judged after a step that could write it.
let stepsRun = 0;
let stepFailures = 0;
const config = loadConfig(root);
// The checks before the steps are cheap, so all of them report before the run stops: one round
// shows every problem. --keep-going does the same for the steps.
const keepGoing = args.includes('--keep-going');
const failed = new Set();
let collecting = false;
const summary = [];
// A check that failed and carried on must not also say it passed.
summary.push = (line) => (failed.has(line.slice(0, line.indexOf(': '))) && line.includes(': PASSED') ? summary.length : Array.prototype.push.call(summary, line));
let label = '';

function finish(ok) {
  summary.push(`verify (${changed ? 'changed' : mode}): ${ok ? 'PASSED' : 'FAILED'}${ok && label ? ` (${label})` : ''}`);
  console.log(`\n${summary.join('\n')}`);
  process.exit(ok ? 0 : 1);
}

// `fatal`: what comes next needs this, so there is nothing to carry on with.
function fail(name, message, { fatal = false } = {}) {
  summary.push(`${name}: FAILED`);
  console.error(`\n${name}: FAILED\n${message}`);
  if (!collecting || fatal) finish(false);
  failed.add(name);
}
function stopIfFailed() {
  if (failed.size > 0 && !keepGoing) finish(false);
}

if (config.error) fail('config', config.error);
if (dropIndex >= 0 && !dropReason) fail('ratchet', '--allow-drop needs the reason: --allow-drop "<why>".');
if ([staged, changed, fast].filter(Boolean).length > 1) fail('verify', 'Use one of --changed, --staged and --fast.');

// One verify per worktree. The staged tier runs inside a commit and never waits; the Stop
// hook takes the lock itself and says so in HARNESS_LOCK_HELD.
if (!staged && process.env.HARNESS_LOCK_HELD !== String(process.ppid)) {
  const lock = takeVerifyLock(root);
  if (!lock.ok) {
    const again = script(config, changed ? 'verify:changed' : fast ? 'verify:fast' : 'verify');
    fail(
      'verify',
      `another verify is running in this checkout (pid ${lock.holder || 'unknown'}). Wait for it, then run ${again} again. ` +
        `If no verify is running, the lock was left by one that crashed: delete ${lock.lock}`,
    );
  }
}

// --- the staged tier: what the next commit carries -----------------------------------------
collecting = true;
if (staged) {
  const files = stagedFiles(root);
  const skips = files
    .filter((file) => isTestFile(file, config))
    .flatMap((file) => unexplainedSkips(stagedContent(root, file), file).map((skip) => ({ file, ...skip })));
  if (skips.length > 0) {
    fail('skipped tests', `${skips.map((skip) => `  ${skip.file}:${skip.line}  ${skip.text}`).join('\n')}\n\nA skipped or focused test is not a passing test. Make it pass, or delete the skip. If a person has decided it stays, the line above it records why: // harness-allow: <reason> (# in Python)`);
  }
  summary.push(`skipped tests: PASSED (${files.length} staged files)`);
  checkRetries(files, (file) => stagedContent(root, file));
  if (config.checks.comments !== false) {
    const problems = commentProblems(addedLines(root, { staged: true }), (file) => stagedContent(root, file), { markers: config.checks.markers !== 'all' });
    if (problems.length > 0) fail('comments', commentsMessage(problems));
    summary.push('comments: PASSED (added lines)');
  }
  if (config.checks.markers === 'all') {
    const problems = markerProblems(files, (file) => stagedContent(root, file));
    if (problems.length > 0) fail('markers', commentsMessage(problems));
    summary.push('markers: PASSED (none in the staged files)');
  }
  stopIfFailed();
  await runSteps((config.verify.steps ?? []).filter((step) => step.staged), files, 'staged');
  finish(failed.size === 0);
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

// --- retries -------------------------------------------------------------------------------
const files = projectFiles(root);
const read = readSource(root);
checkRetries(files, read);

// --- comments on added lines --------------------------------------------------------------
const added = since ? addedLines(root, { since }) : null;
if (config.checks.comments !== false) {
  if (!added) summary.push('comments: skipped (no base branch to tell added lines from old ones)');
  else {
    const problems = commentProblems(added, read, { markers: config.checks.markers !== 'all' });
    if (problems.length > 0) fail('comments', commentsMessage(problems));
    summary.push('comments: PASSED (added lines)');
  }
}

// --- markers in every file ------------------------------------------------------------------
// checks.markers "all": unfinished work lives in the issue tracker, never in the code.
if (config.checks.markers === 'all') {
  const problems = markerProblems(files, read);
  if (problems.length > 0) fail('markers', commentsMessage(problems));
  summary.push('markers: PASSED (no TODO, FIXME, XXX or HACK in any source file)');
}

// --- migrations -----------------------------------------------------------------------------
if (config.checks.migrations) {
  if (!since) summary.push('migrations: skipped (no base branch to compare with)');
  else {
    const result = migrationProblems(root, since, config.checks.migrations);
    if (result.problems.length > 0) fail('migrations', `${result.problems.join('\n')}\n\n${MIGRATIONS_MESSAGE}`);
    const added = result.added > 0 ? `; ${result.added} new, after them` : '';
    summary.push(`migrations: PASSED (${result.base} on the base branch untouched${added})`);
  }
}

// --- the feature map -----------------------------------------------------------------------
// A recipe the next agent can't find, can't follow, or that names a file that is gone
// teaches it the wrong steps. A recipe that names a file this branch changed may now be
// wrong: a note for the agent to drive it again, or with featureMap.require on, a failure
// until the recipe is updated. featureMap.require also wants a recipe for every new screen.
if (config.checks.featureMap !== false) {
  const map = featureMap(root, config);
  const touching = changedList ?? (since ? changedFiles(root, since) : []);
  if (map.present) {
    if (map.problems.length > 0) fail('feature map', map.problems.map((problem) => `  ${problem}`).join('\n'));
    const drafts = map.drafts.length > 0 ? `, ${map.drafts.length} still drafts` : '';
    summary.push(`feature map: PASSED (${map.recipes.length} recipes${drafts})`);
  }
  if (config.featureMap?.require) {
    if (!since) summary.push('feature recipes: skipped (no base branch to compare with)');
    else if (touching.length > 0 && touching.every((file) => matchesAny(file, config.verify.docsOnly))) summary.push('feature recipes: PASSED (only docs changed)');
    else {
      const problems = recipeProblems(map, {
        changed: touching,
        added: newFiles(root, since),
        screens: config.featureMap.screens ?? [],
        ignore: config.featureMap.ignore ?? [],
        userVisible: userVisibleCommits(root, since).length > 0,
      });
      if (problems.length > 0) fail('feature recipes', problems.map((problem) => `  ${problem}`).join('\n'));
      summary.push('feature recipes: PASSED (every new screen has a recipe; on a feat or fix branch, every recipe it touched is updated)');
    }
  } else if (map.present) {
    const touched = recipesTouching(map, touching);
    if (touched.length > 0) {
      const list = touched.map((recipe) => `${recipe.file} (${recipe.touched.slice(0, 3).join(', ')}${recipe.touched.length > 3 ? ', …' : ''})`).join('; ');
      summary.push(`note: this branch changed files these recipes in ${map.dir} name; drive them again, or check they still hold: ${list}`);
    }
  }
}

// --- the changelog ---------------------------------------------------------------------------
// With changelog.file set, a branch with a feat or fix commit adds an entry that names its
// issue under "## [Unreleased]". In CI the checkout is detached, so the branch name comes
// from GITHUB_HEAD_REF.
if (config.changelog?.file) {
  const branch = currentBranch(root) || process.env.GITHUB_HEAD_REF || '';
  const result = changelogCheck(root, config, { since, added: added ?? new Map(), issue: issueIdFromBranch(branch, config) });
  if (!result.ok) fail('changelog', result.message);
  summary.push(`changelog: ${result.note.startsWith('skipped') ? result.note : `PASSED (${result.note})`}`);
}

// --- app changes come with spec changes ------------------------------------------------------
// Before the reuse below: a commit's waiver trailer can come or go on the same tree.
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

// --- reuse a pass on this exact tree -------------------------------------------------------
// The checks above also read the branch's commits, its name and its docs, which can change
// while the recorded pass still covers the code, so they run every time.
if (failed.size === 0 && reuse && !check && dropIndex < 0 && !process.env.CI && (changed || mode === 'full')) {
  const stamp = fingerprint(root);
  const modes = mode === 'full' ? ['full'] : ['full', 'changed'];
  const pass = stamp ? coveringPass(root, stamp, config.verify.docsOnly, matchesAny, modes) : null;
  if (pass?.summary && pass.summary.base === since) {
    label = `reused: this exact tree passed at ${pass.summary.at ?? 'an earlier run'}, against the same base`;
    finish(true);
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
    fail('ratchet', `${BASELINE} is not valid JSON: ${error.message}`, { fatal: true });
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
      : `${coverage.error}\n\nThe API's routes come from e2e.apiRoutesCommand in ${CONFIG_FILE}. Fix the app so it imports, or the command.`, { fatal: true });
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

// --- 3. the ratchet ------------------------------------------------------------------------
const ratchetRef = option('--base') ?? baseRef(root, config);
const ratchetBase = mergeBase(root, ratchetRef);
const allowDrop = script(config, 'verify', '--allow-drop "<reason>"');
let baselineDirty = false;

// CI: the baseline on this branch against the base's. verify only ever tightens it, so a
// loosening was written by hand or by --allow-drop, and either is a person's decision.
if (check) {
  if (!ratchetBase) {
    fail('ratchet', `No ${ratchetRef ?? config.branches.base} to compare with, so the ratchet would measure nothing. Check out with full history (actions/checkout fetch-depth: 0).`, { fatal: true });
  }
  const shown = git(root, ['show', `${ratchetBase}:${BASELINE}`]);
  let before = {};
  try {
    before = shown.ok ? JSON.parse(shown.out) : {};
  } catch {
    before = {};
  }
  // The pull request that installs the harness writes the first baseline: nothing to loosen.
  const adopted = git(root, ['cat-file', '-e', `${ratchetBase}:${CONFIG_FILE}`]).ok;
  const loosened = adopted ? baselineLoosened(before, baseline ?? {}) : [];
  if (loosened.length > 0 && process.env.HARNESS_BASELINE_APPROVED !== 'true') {
    fail(
      'baseline',
      `${loosened.map((problem) => `  ${problem}`).join('\n')}\n\nThis branch lowers the bar in ${BASELINE}. That is a person's decision: ` +
        'if a person agrees, they approve it on the pull request (the harness-baseline-approved label sets HARNESS_BASELINE_APPROVED=true) and re-run CI. ' +
        'Otherwise restore what fell.',
    );
  }
  summary.push(loosened.length > 0 ? `baseline: PASSED (approved on the pull request: ${loosened.join('; ')})` : `baseline: PASSED (not loosened since ${ratchetRef})`);
}

// Files over checks.maxLines: the ones over it at adoption may shrink, never grow.
const lineSetting = maxLinesSetting(config);
if (lineSetting) {
  const result = maxLinesCheck(files, read, lineSetting, baseline?.maxLinesExempt);
  if (result.problems.length > 0) fail('max lines', maxLinesMessage(result.problems, lineSetting));
  if (result.changed && !check) {
    baseline = { ...(baseline ?? {}), maxLinesExempt: result.exempt };
    baselineDirty = true;
  }
  const older = Object.keys(result.exempt).length;
  summary.push(`max lines: PASSED (no source file over ${lineSetting.limit} lines of code${older ? `; ${older} older files over it, none grown` : ''})`);
}

// The figures that may only improve, measured from the files (coverage comes after the steps).
const figureSettings = ratchetSettings(config);
{
  const measured = {};
  const where = {};
  const add = (result) => {
    Object.assign(measured, result.figures);
    Object.assign(where, result.where);
  };
  if (figureSettings.suppressions) add(suppressions(files, read, figureSettings.suppressions));
  if (figureSettings.budgets) {
    const ts = loadTypeScript(root);
    if (!ts) fail('budgets', 'ratchet.budgets reads the code with the project\'s own TypeScript: add typescript as a dev dependency.', { fatal: true });
    add(budgets(files, read, figureSettings.budgets, config, ts));
  }
  if (figureSettings.duplication) {
    const result = duplication(root, figureSettings.duplication);
    if (result.error) fail('duplication', result.error, { fatal: true });
    add(result);
  }
  if (applyFigures(measured, where)) baselineDirty = true;
}

// --- the test counts -----------------------------------------------------------------------
// The bar is the count where this branch left its base: a branch may add tests, never lose
// them, unless a person recorded why on this branch (--allow-drop).
const bar = ratchetBase ? scanTestsAt(root, config, ratchetBase) : null;
const baseDrops = (() => {
  if (!ratchetBase) return 0;
  const shown = git(root, ['show', `${ratchetBase}:${BASELINE}`]);
  try {
    return shown.ok ? (JSON.parse(shown.out).drops ?? []).filter((drop) => !drop.figures).length : 0;
  } catch {
    return 0;
  }
})();
// Only a drop of the test counts lets them fall; a figure's drop moves its figure.
const recordedDrop = (baseline?.drops ?? []).filter((drop) => !drop.figures).length > baseDrops;
if (!bar) {
  summary.push(`ratchet: PASSED (no base branch to compare with; ${counts.testFiles} files, ${counts.testCases} cases)`);
} else {
  const fell = ['testFiles', 'testCases'].filter((key) => counts[key] < bar[key]);
  if (fell.length > 0 && dropReason) {
    if (check) fail('ratchet', '--allow-drop cannot be combined with --check.', { fatal: true });
    const drops = [...(baseline?.drops ?? []), { date: new Date().toISOString().slice(0, 10), base: ratchetBase, from: bar, to: counts, reason: dropReason }];
    baseline = { ...(baseline ?? {}), drops };
    if (failed.size === 0) writeBaseline(baseline);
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
  baseline = {
    ...baseline,
    ...exemptKey,
    ...(baseline?.axeExempt && { axeExempt }),
    ...(baseline?.routesExempt && { routesExempt }),
  };
  baselineDirty = true;
  summary.push(`exemptions: ${exempt.length + axeExempt.length + routesExempt.length} left`);
}
if (baselineDirty && !check && failed.size === 0) {
  writeBaseline(baseline);
  summary.push(`note: ${BASELINE} tightened or recorded a drop; commit it with this change`);
}

// --- 4. the configured steps ---------------------------------------------------------------
stopIfFailed();
collecting = false;
const steps = config.verify.steps ?? [];
if (steps.length === 0) {
  fail('steps', `${CONFIG_FILE} has no verify.steps. A gate that runs nothing can't fail, so it proves nothing.`);
}

// Taken after the baseline is written, so a recorded drop is part of the tree that passed.
const startStamp = fingerprint(root);
let baselineAfterSteps = false;

if (changedList && changedList.every((file) => matchesAny(file, config.verify.docsOnly))) {
  label = 'docs only';
  summary.push('steps: skipped (only docs changed)');
} else {
  await runSteps(steps, changedList, mode);
  stopIfFailed();
  if (failed.size === 0) {
    checkCoverage();
    coverageRatchet();
  }
}
if (failed.size > 0) finish(false);

// --- record the pass -----------------------------------------------------------------------
const endStamp = fingerprint(root);
// The coverage figures are measured after the steps, so a tightened baseline is the one
// file the run itself may change.
const movedDuringRun = startStamp && endStamp && endStamp !== startStamp ? changedBetween(root, startStamp, endStamp) : [];
const onlyBaseline = baselineAfterSteps && movedDuringRun.length > 0 && movedDuringRun.every((file) => file === BASELINE);
if (startStamp && (endStamp === startStamp || onlyBaseline)) {
  // A --changed run that a trigger file escalated is recorded as the full pass it was.
  recordPass(root, endStamp, [...summary, `verify (${changed ? 'changed' : mode}): PASSED`], mode, since);
} else if (startStamp && endStamp && git(root, ['rev-parse', '--git-dir']).ok) {
  const moved = changedBetween(root, startStamp, endStamp).slice(0, 10).join(', ');
  summary.push(
    `note: the run itself changed files (${moved}), so this pass is not recorded for the Stop hook or a PR. ` +
      'Add build output to .gitignore, or commit generated files, then run verify again.',
  );
}
finish(true);

// No retries in the runner configs, tests, scripts or verify steps among `files`.
function checkRetries(files, read) {
  if (config.checks.retries === false) return;
  const candidates = files.filter((file) => isRunnerConfig(file) || isTestFile(file, config) || /(^|\/)package\.json$/.test(file));
  const commands = (config.verify.steps ?? []).flatMap((step) => [step.run, step.changed, step.staged]);
  const problems = retryProblems(candidates, read, config, commands);
  if (problems.length > 0) fail('retries', `${problems.join('\n')}\n\n${RETRIES_MESSAGE}`);
  summary.push('retries: PASSED (none in the test runners, tests, scripts or steps)');
}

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
  const report = coverageReport('changed-line coverage');
  const uncovered = uncoveredChangedLines(report, added, root);
  if (uncovered.length > 0) {
    const list = uncovered.slice(0, 20).map((item) => `  ${item.file}:${item.line} (${item.kind})`).join('\n');
    const more = uncovered.length > 20 ? `\n  ... and ${uncovered.length - 20} more` : '';
    fail('changed-line coverage', `${list}${more}\n\nThese added lines never ran under the tests. Write the test that runs them, with an assertion on what they do. If a line can't run in a test, it may not need to exist.`);
  }
  summary.push('changed-line coverage: PASSED (every added line ran under the tests)');
}

// The istanbul report the test steps wrote during this run.
function coverageReport(name) {
  const reportPath = join(root, config.coverage.report);
  if (!existsSync(reportPath) || statSync(reportPath).mtimeMs < started - 1000) {
    fail(name, `the test steps did not write ${config.coverage.report} during this run. Turn on the JSON coverage reporter in the test step (vitest: --coverage --coverage.reporter=json; jest: --coverage --coverageReporters=json), or set coverage.report in ${CONFIG_FILE}.`);
  }
  try {
    return JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    fail(name, `${config.coverage.report} is not valid JSON: ${error.message}`);
  }
}

// ratchet.coverage: the whole suite's coverage, so only where the test step ran all of it.
function coverageRatchet() {
  if (!figureSettings.coverage) return;
  if (mode !== 'fast' && mode !== 'full') {
    summary.push('coverage figures: skipped (the changed tier runs only the related tests)');
    return;
  }
  if (stepsRun === 0) return;
  if (applyFigures(coverageFigures(coverageReport('coverage figures')), {}) && !check) {
    writeBaseline(baseline);
    baselineAfterSteps = true;
    summary.push(`note: ${BASELINE} tightened or recorded a drop; commit it with this change`);
  }
}

// Compares measured figures with the baseline's: fails on a worse one, unless --allow-drop
// records it; tightens improved ones. True when `baseline` changed and should be written.
function applyFigures(measured, where) {
  if (Object.keys(measured).length === 0) return false;
  const { worse, next, tightened } = compareFigures(measured, baseline?.figures);
  const shown = Object.entries(measured).map(([name, value]) => `${name} ${value}`).join(', ');
  if (worse.length > 0) {
    if (!dropReason) {
      fail('ratchet figures', figuresMessage(worse, where, allowDrop));
      return false;
    }
    if (check) fail('ratchet', '--allow-drop cannot be combined with --check.', { fatal: true });
    for (const { name, to } of worse) next[name] = to;
    const figures = Object.fromEntries(worse.map(({ name, from, to }) => [name, { from, to }]));
    const drops = [...(baseline?.drops ?? []), { date: new Date().toISOString().slice(0, 10), figures, reason: dropReason }];
    baseline = { ...(baseline ?? {}), figures: next, drops };
    summary.push(`figures: PASSED (drop recorded: ${dropReason}; ${shown})`);
    return true;
  }
  summary.push(`figures: PASSED (${shown})`);
  if (!tightened || check) return false;
  baseline = { ...(baseline ?? {}), figures: next };
  return true;
}

// Runs one step's command with its output streamed to the terminal as it comes, and kept
// (the last 2 MB) for the failure block and the test count.
function runCommand(command) {
  const KEEP = 2 * 1024 * 1024;
  return new Promise((resolve) => {
    let output = '';
    const keep = (chunk, stream) => {
      stream.write(chunk);
      output += chunk;
      if (output.length > KEEP) output = output.slice(-KEEP);
    };
    const child = spawn(command, { cwd: root, shell: true, stdio: ['inherit', 'pipe', 'pipe'], env: { CI: '1', ...process.env } });
    // Whole characters only: a chunk boundary can split a multibyte `×` or `›`.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => keep(chunk, process.stdout));
    child.stderr.on('data', (chunk) => keep(chunk, process.stderr));
    child.on('error', (error) => {
      output += `\n${error.message}\n`;
    });
    child.on('close', (code, signal) => resolve({ status: code ?? (signal ? 128 : 1), signal, output }));
  });
}

// What a failed step leaves for the agent: the block on stderr, and the same block in the
// git dir for the Stop hook to send instead of the log's tail.
function failStep(step, seconds, command, block) {
  const time = String(seconds).includes('killed') ? seconds : `${seconds}s`;
  const text = `${step.name}: FAILED (${time}) \`${command}\`\n${block}`;
  const dir = stateDir(root);
  if (dir) writeFileSync(join(dir, 'last-failure'), `${text}\n`, { flag: stepFailures > 0 ? 'a' : 'w' });
  stepFailures++;
  summary.push(`${step.name}: FAILED (${seconds}s)`);
  console.error(`\n${text}`);
  if (!keepGoing) finish(false);
  failed.add(step.name);
}

// Runs the steps for a tier. `files` is the changed or staged list, or null for "all".
async function runSteps(list, files, tier) {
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
    // A step's file list holds files that exist. With only deletions there is nothing to hand
    // it, and running it in full is CI's.
    if (template && present.length === 0) {
      summary.push(`${step.name}: skipped (the changed files that match were deleted; CI runs it in full)`);
      continue;
    }
    const command = template ? template.replaceAll('{files}', present.map(quote).join(' ')) : step.run;
    console.log(`\n--- ${step.name}: ${command}`);
    const started = Date.now();
    const result = await runCommand(command);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.status !== 0) {
      failStep(step, result.signal ? `${seconds}s, killed by ${result.signal}` : seconds, command, failureBlock(result.output, { tests: step.expect === 'tests' }));
      continue;
    }
    // A step that expects tests and ran none proved nothing. Its `changed` command may
    // rightly find no related test (a change to a script or a style), so that is a note.
    let detail = '';
    if (step.expect === 'tests') {
      const count = testsRun(result.output);
      const scopedRun = command !== step.run;
      if (!count && !scopedRun) {
        failStep(
          step,
          seconds,
          command,
          `  ${step.name}: FAILED: the step ran no tests, so it proved nothing. Check the command and the test include pattern; run it alone: ${command}` +
            (count === null ? '\n  (No test count was found in its output. verify reads vitest, jest, node:test, Playwright, pytest, dart test, flutter test, PHPUnit and Pest; for another runner, remove "expect" from the step.)' : ''),
        );
        continue;
      }
      detail = count ? `; ${count} tests` : '; no test is related to the changed files';
    }
    summary.push(`${step.name}: PASSED (${seconds}s${detail})`);
    stepsRun++;
  }
}

function quote(file) {
  return /^[\w./@:+-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`;
}
