// Loads harness.config.json from the project root, over the defaults below.
// A guard must never trap a session on a broken config, so a parse error comes back as
// `error` beside the defaults. verify.mjs fails on it; the guards carry on.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CONFIG_FILE = 'harness.config.json';
// The test ratchet's record. The project owns it; verify writes it.
export const BASELINE_FILE = 'harness.baseline.json';
// Where git finds the hooks: small committed shims that run the installed package, so a
// checkout without node_modules fails loudly instead of running no hooks at all.
export const HOOKS_PATH = '.githooks';
// Before 0.4 the hooks path pointed into the package itself. `init` migrates it.
export const LEGACY_HOOKS_PATH = 'node_modules/hiro-harness/git-hooks';

// How to run one of the package.json scripts `init` adds (verify, verify:fast, pr), with
// the project's package manager. npm needs `--` before a script's own arguments.
export function script(config, name, args = '') {
  const pm = config.packageManager ?? 'pnpm';
  const separator = args && pm === 'npm' ? ' --' : '';
  return `${pm} run ${name}${separator}${args ? ` ${args}` : ''}`;
}

export const DEFAULTS = {
  packageManager: 'pnpm',
  // A ClickUp task id: CU-<id> as ClickUp's GitHub integration writes it (CU-86abc123),
  // or a custom task id (KYS-42) when the workspace has custom ids switched on.
  // ClickUp's ids are base-36 numbers, so none starts with a zero: CU-0trial is a placeholder.
  issuePattern: 'CU-(?=[a-z]*[0-9])[1-9a-z][a-z0-9]{5,}|(?!CU-)[A-Z][A-Z0-9]*-[0-9]+',
  // false: a branch or a commit may go without an id (a repository that never had them).
  issueRequired: true,
  branches: {
    base: 'development',
    protected: ['main', 'staging', 'development'],
    types: ['feature', 'fix'],
  },
  commit: {
    types: ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'build', 'ci', 'chore', 'revert'],
    maxHeaderLength: 72,
  },
  tests: {
    // JavaScript (__tests__/, *.test.*, *.spec.*) pytest (test_*.py, *_test.py), Dart (*_test.dart), PHP (*Test.php).
    filePattern: '(^|/)__tests__/.*\\.[cm]?[jt]sx?$|\\.(test|spec)\\.[cm]?[jt]sx?$|(^|/)test_[^/]*\\.py$|(^|/)[^/]*_test\\.py$|_test\\.dart$|Test\\.php$',
  },
  // Browser proof. With requireScreenshots on, every Playwright spec must capture a
  // screenshot and a pull request must list at least one. `init` turns it on for web apps.
  e2e: {
    requireScreenshots: false,
    specPattern: '(^|/)e2e/.*\\.(spec|test)\\.[cm]?[jt]sx?$|\\.e2e\\.[cm]?[jt]sx?$',
    // checkPage( is the e2e-tests skill's fixture: a screenshot and an axe check in one call.
    screenshotPattern: '\\.screenshot\\(|toHaveScreenshot\\(|checkPage\\(',
    screenshotDir: 'test-results/screenshots',
    // Every spec that captures a screenshot also runs an axe accessibility check.
    requireAxe: false,
    axePattern: 'AxeBuilder|checkA11y|checkPage\\(|expectAccessible|toPassAxe',
    // Every Next.js page route is visited by a spec.
    pageRoutes: false,
    // A command that prints the API's OpenAPI document; every path in it is visited by a spec.
    apiRoutesCommand: null,
    // Modules that export the app's route helpers (`src/lib/routes.ts`). A spec that opens a
    // page through one (`page.goto(routes.items.detail(id))`) counts as visiting it.
    routeHelpers: [],
    // A branch that changes these files changes an e2e spec too, unless a person waives it
    // with an `E2E-Not-Needed: <reason>` commit trailer.
    requireSpecUpdate: false,
    appPaths: [],
  },
  // A pull request needs a verdict from an agent that did not write the change. `init`
  // turns it on for new projects.
  review: { independentVerdict: false },
  // githooks: core.hooksPath is .githooks. lefthook: lefthook.yml calls the shims (init
  // writes it). integrate: husky or the project's own hooks folder calls the shims.
  // none: no git hooks (CI still holds the rules).
  hooks: 'githooks',
  // Rules on the lines a branch adds, so adopting them never fails on old code.
  // featureMap: the verify-app recipes are indexed, complete, and name files that exist.
  // retries: no retry in a test runner's config, a test, a script or a verify step.
  // markers: "added" judges TODO, FIXME, XXX and HACK on added lines (with the comments
  // rule); "all" in every source file.
  // maxLines: off, a number, or { limit, ignore }: no source file over that many lines of
  // code. The files over it at adoption are listed in the baseline and may only shrink.
  // migrations: a glob (or a list) for the migration files: one on the base branch is never
  // edited, and a new one sorts after all of them.
  checks: { comments: true, featureMap: true, retries: true, markers: 'added', maxLines: null, migrations: null },
  // The ratchet's figures beyond the test counts, each off by default (src/lib/figures.mjs):
  // suppressions (true or { ignore }), coverage (true: from coverage.report, fast and full
  // tiers), budgets (true or { paths, ignore, maxFunctionLines, maxParams }: needs the
  // project's typescript), duplication (true or { paths, ignore, minTokens }: needs jscpd).
  ratchet: {},
  // Opt-in: with require on, a feat or fix branch that changes a file a recipe names
  // updates that recipe (files matching `ignore` excepted), and a new file matching
  // `screens` (globs: the app's pages or routes) is named by a recipe. `dir` moves the map
  // (default .claude/skills/verify-app/features).
  featureMap: { require: false, screens: [], ignore: [] },
  // Opt-in: with `file` set (e.g. "CHANGELOG.md"), a branch with a feat or fix commit adds
  // an entry naming its issue under "## [Unreleased]" (Keep a Changelog).
  changelog: { file: null },
  // Opt-in: with requireTestSteps on, `pr` refuses a feat or fix branch whose body has no
  // numbered "## Test steps".
  pr: { requireTestSteps: false },
  // The other repositories that read what this one writes (a web app that calls this API,
  // a worker that reads its payloads), as { name, path } with path relative to this root.
  // `hiro-harness blast-radius` searches them for what a change removed or renamed.
  related: [],
  // Opt-in: every added statement and branch must run under the tests. The test steps
  // write the istanbul JSON report.
  coverage: { changedLines: false, report: 'coverage/coverage-final.json' },
  verify: {
    steps: [],
    // A change to one of these makes `verify --changed` a full run: the import graph can't
    // see what they affect.
    fullRunTriggers: ['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb', 'tsconfig*.json', '*.config.{js,mjs,cjs,ts,mts,cts}', '.env*', 'harness.config.json', '.nvmrc', '.node-version', 'pyproject.toml', 'uv.lock', '.python-version', 'conftest.py', 'poetry.lock', 'requirements*.txt', 'pubspec.yaml', 'pubspec.lock', 'analysis_options.yaml', 'composer.json', 'composer.lock', 'phpunit.xml', 'phpunit.xml.dist', 'phpstan.neon', 'phpstan.neon.dist', 'pint.json'],
    // A change only to these runs no step, and keeps an earlier pass.
    docsOnly: ['*.md', '*.mdx', 'docs/**'],
    // The git pre-commit hook runs `verify --staged` (true), nothing (false), or "changed":
    // the changed tier whenever the working tree is exactly what is committed, reusing a pass
    // on that tree, and the staged tier when the commit carries only part of the work.
    preCommit: true,
    // The git pre-push hook runs the changed tier on what is pushed, reusing a pass.
    prePush: false,
  },
  // changed: verify what this branch changed when the agent finishes. full: the whole gate.
  // fast: the whole gate minus the full-tier steps. off: CI and the git hooks only.
  stopHook: { mode: 'changed', maxAttempts: 2 },
};

export function hasHarness(root) {
  return Boolean(root) && existsSync(join(root, CONFIG_FILE));
}

export function loadConfig(root) {
  const config = structuredClone(DEFAULTS);
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) return { ...config, error: `${CONFIG_FILE} not found in ${root}` };
  let user;
  try {
    user = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return { ...config, error: `${CONFIG_FILE} is not valid JSON: ${error.message}` };
  }
  for (const [key, value] of Object.entries(user)) {
    const isSection = value && typeof value === 'object' && !Array.isArray(value);
    config[key] = isSection ? { ...config[key], ...value } : value;
  }
  // Pre-0.4 configs mark slow steps "fast": false; that is the full tier.
  for (const step of config.verify.steps ?? []) {
    if (step.fast === false && !step.tier) step.tier = 'full';
  }
  return config;
}
