// `hiro-harness init`: sets a project up for the harness, new or existing. Run it again
// after upgrading the package: it refreshes what the harness owns and leaves the rest.
//
//   hiro-harness init [project-dir] [--dry-run] [--preset nextjs|react-vite|node|react-native|library|flutter|dart|php|python]
//                      [--pm pnpm|npm|yarn|bun] [--base <branch>] [--hooks auto|githooks|lefthook|integrate|none]
//
// `hiro-harness install` is the usual way in: it asks, adds the dependency, then runs this.
//
// --dry-run prints what would change and writes nothing: no file, no `git init`, no git config.
//
// No harness code is copied into the project beyond two launchers: the hooks, verify and
// the git hook rules run from the installed package. What init writes:
//   replaced on every run
//     the block between the hiro-harness markers in AGENTS.md and CLAUDE.md
//     the harness's hook entries in .claude/settings.json, and .claude/harness-hook.mjs
//     the git hook shims in .githooks/ (and, with hooks: integrate, a line in .husky/*)
//     the Claude Code skills' SKILL.md files (harness-setup, verify-app, maintain-docs,
//     e2e-tests for a web app) and the engineering skill's folders
//   created once, then the project's to edit
//     harness.config.json, harness.baseline.json, .github/pull_request_template.md,
//     .github/workflows/verify.yml, docs/agents/README.md, .claude/skills/verify-app/app.md,
//     .claude/skills/verify-app/features/README.md,
//     the verify, verify:changed, verify:staged, verify:fast, pr and prepare scripts
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE_FILE, CONFIG_FILE, DEFAULTS, HOOKS_PATH, LEGACY_HOOKS_PATH, loadConfig, script } from './lib/config.mjs';
import { routeCoverage } from './lib/e2e-coverage.mjs';
import { VERIFY_WORKFLOW, ciBranches, missingBranches, movingNodeVersion, nodeVersionSetting, repeatedWork, titleTypes, withBranches } from './lib/ci.mjs';
import { hooksPathArgs } from './lib/hooks-path.mjs';
import { sameFolder } from './lib/git.mjs';
import { allDependencies, detectBase, detectStack, hasOtherLanguage, notAProject, openapiCommand, pythonProjects, pythonSteps, webAppDirs, workspacePackageDirs } from './lib/detect.mjs';
import { ciSetup, dartProjects, dartSteps, phpProjects, phpSteps } from './lib/projects.mjs';
import { GIT_HOOKS, PACKAGE_MANAGERS, detectPackageManager } from './lib/preflight.mjs';
import { scanTests } from './lib/tests-scan.mjs';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATES = join(PACKAGE_ROOT, 'templates');
const { name: PACKAGE, version: VERSION } = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
const BLOCK = /<!-- hiro-harness:start[\s\S]*?<!-- hiro-harness:end -->\n?/;
const PR_TEMPLATE = '.github/pull_request_template.md';
const SETTINGS = '.claude/settings.json';

// Presets whose product is seen in a browser: Playwright tests with screenshots are required.
const BROWSER_PRESETS = ['nextjs', 'react-vite'];

// Each preset is the list of package.json scripts verify runs, in order. `fast: false`
// marks a slow step that `verify --fast` skips. The suggestion is printed when the
// project has no such script yet.
const PRESETS = {
  nextjs: [
    { name: 'typecheck', suggest: 'tsc --noEmit' },
    { name: 'lint', suggest: 'eslint .' },
    { name: 'test', suggest: 'vitest run' },
    { name: 'build', suggest: 'next build', fast: false },
    // The browser proof: Playwright against the running app.
    { name: 'test:e2e', suggest: 'playwright test', fast: false },
  ],
  'react-vite': [
    { name: 'typecheck', suggest: 'tsc --noEmit' },
    { name: 'lint', suggest: 'eslint .' },
    { name: 'test', suggest: 'vitest run' },
    { name: 'build', suggest: 'vite build', fast: false },
    { name: 'test:e2e', suggest: 'playwright test', fast: false },
  ],
  node: [
    { name: 'typecheck', suggest: 'tsc --noEmit' },
    { name: 'lint', suggest: 'eslint .' },
    { name: 'test', suggest: 'vitest run' },
    { name: 'build', suggest: 'tsc -p tsconfig.json', fast: false },
  ],
  library: [
    { name: 'typecheck', suggest: 'tsc --noEmit' },
    { name: 'lint', suggest: 'eslint .' },
    { name: 'test', suggest: 'vitest run' },
    { name: 'build', suggest: 'tsc -p tsconfig.json', fast: false },
  ],
  // Their steps come from the Dart, PHP and Python projects found (lib/projects.mjs).
  flutter: [],
  dart: [],
  php: [],
  python: [],
  'react-native': [
    { name: 'typecheck', suggest: 'tsc --noEmit' },
    { name: 'lint', suggest: 'eslint .' },
    { name: 'test', suggest: 'jest' },
  ],
};

function die(message) {
  console.error(`hiro-harness: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const VALUE_OPTIONS = ['--preset', '--pm', '--base', '--hooks'];
const positional = args.filter((arg, index) => !arg.startsWith('--') && !VALUE_OPTIONS.includes(args[index - 1]));
if (positional.length > 1 || args.includes('--help')) {
  die('usage: hiro-harness init [project-dir] [--dry-run] [--preset <preset>] [--pm pnpm|npm|yarn|bun] [--base <branch>] [--hooks auto|githooks|lefthook|integrate|none]');
}
const dryRun = args.includes('--dry-run');
const target = resolve(positional[0] ?? '.');
const wrongPlace = notAProject(target);
if (wrongPlace) die(wrongPlace);
// A Dart, PHP or Python repository has no package.json. The harness runs from node_modules
// there too, so init writes a small private one.
const otherLanguage = hasOtherLanguage(target);
const madePackage = !existsSync(join(target, 'package.json')) && otherLanguage;
if (!existsSync(join(target, 'package.json')) && !otherLanguage) {
  die(`${target} has no package.json. Scaffold the app first (create-next-app, create-expo-app, your server starter), add ${PACKAGE} as a dev dependency, then run init.`);
}

const report = [];
const notes = [];
const PAST = { create: 'created', update: 'updated', set: 'set', unset: 'unset', keep: 'kept' };
// One report line: what happened or, in a dry run, what would.
function log(verb, text) {
  const label = verb === 'keep' ? (dryRun ? 'keep' : 'kept') : dryRun ? `would ${verb}` : PAST[verb];
  report.push(`${label.padEnd(dryRun ? 14 : 9)}${text}`);
}
function git(gitArgs) {
  const result = spawnSync('git', gitArgs, { cwd: target, encoding: 'utf8' });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() };
}
const has = (path) => existsSync(join(target, path));
const read = (path) => readFileSync(join(target, path), 'utf8');
function write(path, content) {
  if (dryRun) return;
  mkdirSync(dirname(join(target, path)), { recursive: true });
  writeFileSync(join(target, path), content);
}
function createOnce(path, content) {
  if (has(path)) {
    log('keep', path);
    return;
  }
  write(path, content);
  log('create', path);
}
function readJson(path) {
  try {
    return JSON.parse(read(path));
  } catch (error) {
    return die(`${path} is not valid JSON: ${error.message}`);
  }
}
function fill(text, values) {
  return text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (whole, key) => values[key] ?? whole);
}
const filesUnder = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => relative(dir, join(item.parentPath ?? item.path, item.name)).replaceAll('\\', '/')).sort();
const template = (name) => readFileSync(join(TEMPLATES, name), 'utf8');

// --- git -------------------------------------------------------------------------------------
const top = git(['rev-parse', '--show-toplevel']);
const isRepo = top.ok;
if (!isRepo) {
  if (!dryRun && !git(['init', '-b', 'main']).ok) die('could not run `git init` in the project directory.');
  log('create', 'a git repository on branch main (`git init -b main`)');
} else if (!sameFolder(top.out, target)) {
  die(`run init at the repository root: ${top.out}`);
}

// --- what kind of project is this? -----------------------------------------------------------
const pkg = madePackage ? { private: true, scripts: {} } : readJson('package.json');
if (madePackage) log('create', 'package.json (private, only to install and run the harness)');
// In a monorepo the framework is a dependency of a workspace package, not of the root.
const dependencies = allDependencies(target);
const pm = option('--pm') ?? detectPackageManager(target);
if (!PACKAGE_MANAGERS[pm]) die(`unknown package manager "${pm}". Use one of: ${Object.keys(PACKAGE_MANAGERS).join(', ')}.`);

const preset = option('--preset') ?? detectStack(target);
if (!PRESETS[preset]) die(`unknown preset "${preset}". Use one of: ${Object.keys(PRESETS).join(', ')}.`);

if (!{ ...pkg.dependencies, ...pkg.devDependencies }[PACKAGE]) {
  notes.push(`${PACKAGE} is not a dev dependency of this project yet. The hooks, the git hooks and the scripts all run it from node_modules, so add it before anything else.`);
}

// --- how the git hooks are switched on -------------------------------------------------------
// githooks: core.hooksPath is .githooks. integrate: the project's own hook manager (husky,
// lefthook, a hooks folder of its own) calls the shims. none: no git hooks.
const currentHooksPath = git(['config', '--get', 'core.hooksPath']).out;
const husky = has('.husky');
const lefthook = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml'].some(has);
const ownHooksPath = currentHooksPath && currentHooksPath !== HOOKS_PATH && currentHooksPath !== LEGACY_HOOKS_PATH;
const HOOK_MODES = ['githooks', 'lefthook', 'integrate', 'none'];
const hooksOption = option('--hooks');
if (hooksOption && ![...HOOK_MODES, 'auto'].includes(hooksOption)) die(`unknown --hooks "${hooksOption}". Use one of: auto, ${HOOK_MODES.join(', ')}.`);
const detectedHooks = husky || lefthook || ownHooksPath ? 'integrate' : 'githooks';

// --- harness.config.json ---------------------------------------------------------------------
const python = pythonProjects(target);
for (const project of python) {
  const where = project.dir === '.' ? 'the root' : `${project.dir}/`;
  if (pythonSteps(project).length === 0) notes.push(`${where} is a Python project that lists none of pytest, ruff, ty or mypy, so verify has no steps for it. Add them (for uv: \`uv add --dev pytest ruff ty\`), then add its checks as steps in ${CONFIG_FILE}.`);
}
const dart = dartProjects(target);
const php = phpProjects(target);
for (const project of php) {
  if (phpSteps(project).length === 0) notes.push(`${project.dir === '.' ? 'composer.json' : `${project.dir}/composer.json`} lists no formatter, static analysis or test tool, so verify has no steps for it. Add them (\`composer require --dev laravel/pint phpstan/phpstan pestphp/pest\`), then add its checks as steps in ${CONFIG_FILE}.`);
}
const base = option('--base') ?? detectBase(target);

// For a web app the e2e suite is held to the app: screenshots and axe in every spec, every
// page route and API path visited, and app changes that come with spec changes. The app
// paths are the web packages' source and the Python services' code.
// Not all of src/: a pure function has nothing a browser can see, and a rule that asks for a
// browser test anyway gets one that cannot fail.
const SCREENS = ['app/**', 'pages/**', 'components/**', 'src/app/**', 'src/pages/**', 'src/components/**', 'src/**/*.{tsx,jsx,vue,svelte}'];
function e2eConfig() {
  const web = BROWSER_PRESETS.includes(preset);
  if (!web) return { ...DEFAULTS.e2e, ...mobileE2e() };
  const at = (dir) => (dir === '.' ? '' : `${dir}/`);
  const webDirs = webAppDirs(target);
  const services = python.filter((project) => project.uv || pythonSteps(project).length > 0);
  const appPaths = [
    ...(webDirs.length > 0 ? webDirs : ['.']).flatMap((dir) => SCREENS.map((glob) => `${at(dir)}${glob}`)),
    ...services.map((project) => `${at(project.dir)}**/*.py`),
  ];
  const apiCommand = services.filter((project) => project.uv).map((project) => openapiCommand(target, project)).find(Boolean) ?? null;
  return {
    ...DEFAULTS.e2e,
    requireScreenshots: true,
    requireAxe: true,
    pageRoutes: preset === 'nextjs',
    apiRoutesCommand: apiCommand,
    requireSpecUpdate: true,
    appPaths: [...new Set(appPaths)],
  };
}

// Flutter's integration tests and React Native's Maestro or Detox flows need a device, so CI
// setup is the project's. What verify can hold without one: app changes come with a flow.
function mobileE2e() {
  if (preset === 'flutter') {
    const apps = dart.filter((project) => project.flutter);
    if (!apps.some((project) => project.integration)) {
      notes.push('This Flutter app has no integration tests. Add integration_test (or patrol), then set e2e.requireSpecUpdate and e2e.appPaths in harness.config.json, so app changes come with a test.');
      return {};
    }
    const at = (dir) => (dir === '.' ? '' : `${dir}/`);
    return { specPattern: '(^|/)(integration_test|patrol_test)/.*_test\\.dart$', requireSpecUpdate: true, appPaths: apps.map(({ dir }) => `${at(dir)}lib/**/*.dart`) };
  }
  if (preset === 'react-native') {
    if (!has('.maestro') && !has('e2e')) {
      notes.push('This React Native app has no end-to-end flows. Add Maestro (.maestro/) or Detox (e2e/), then set e2e.requireSpecUpdate and e2e.appPaths in harness.config.json, so app changes come with a flow.');
      return {};
    }
    return { specPattern: '(^|/)\\.maestro/.*\\.ya?ml$|(^|/)e2e/.*\\.(spec|test|e2e)\\.[cm]?[jt]sx?$', requireSpecUpdate: true, appPaths: ['app/**', 'components/**', 'src/{app,screens,components,navigation}/**', 'src/**/*.{tsx,jsx}', 'App.{js,jsx,ts,tsx}'] };
  }
  return {};
}

// A title check the project already has decides the types: a title has to pass both.
const prTitles = titleTypes(target);
const freshConfig = {
  preset,
  packageManager: pm,
  issuePattern: DEFAULTS.issuePattern,
  issueRequired: DEFAULTS.issueRequired,
  branches: {
    ...DEFAULTS.branches,
    base,
    protected: [...new Set([...DEFAULTS.branches.protected, base])],
  },
  commit: prTitles ? { ...DEFAULTS.commit, types: prTitles.types } : DEFAULTS.commit,
  hooks: hooksOption && hooksOption !== 'auto' ? hooksOption : detectedHooks,
  e2e: e2eConfig(),
  review: { independentVerdict: true },
  verify: {
    steps: [
      ...PRESETS[preset].map(({ name, fast }) => ({
        name,
        run: `${pm} run ${name}`,
        ...(fast === false && { tier: 'full' }),
      })),
      // Python services beside the JavaScript (a FastAPI `api/`): their own uv steps.
      ...python.flatMap(pythonSteps),
      ...dart.flatMap(dartSteps),
      ...php.flatMap(phpSteps),
    ],
  },
  stopHook: DEFAULTS.stopHook,
};
const hadConfig = has(CONFIG_FILE);
createOnce(CONFIG_FILE, `${JSON.stringify(freshConfig, null, 2)}\n`);
// An existing config is the project's and wins. Otherwise use the one just made (kept in
// memory, because a dry run wrote nothing to read back).
const config = hadConfig ? loadConfig(target) : { ...structuredClone(DEFAULTS), ...freshConfig };
if (config.error) die(config.error);
if (!hadConfig && prTitles) notes.push(`commit.types in ${CONFIG_FILE} is the list ${prTitles.file} already accepts for pull request titles: ${prTitles.types.join(', ')}.`);
// A --hooks flag on a later run changes the mode, and is recorded.
if (hadConfig && hooksOption && hooksOption !== 'auto' && config.hooks !== hooksOption) {
  config.hooks = hooksOption;
  const saved = readJson(CONFIG_FILE);
  write(CONFIG_FILE, `${JSON.stringify({ ...saved, hooks: hooksOption }, null, 2)}\n`);
  log('update', `${CONFIG_FILE} (hooks: ${hooksOption})`);
} else if (hadConfig && !readJson(CONFIG_FILE).hooks) {
  config.hooks = detectedHooks;
}

// --- AGENTS.md and CLAUDE.md -----------------------------------------------------------------
const values = {
  VERSION,
  BASE: config.branches.base,
  TYPES_PATTERN: config.branches.types.map((type) => `${type}/*`).join(', '),
  TYPE_EXAMPLE: config.branches.types[0],
  PROTECTED: config.branches.protected.join(', '),
  PROTECTED_LIST: ciBranches(config).join(', '),
  ISSUE_CHECK: config.issueRequired === false ? 'Name its id in the branch and the commits when it has one' : 'Branch names and commits need its id',
  COMMIT_TYPES: config.commit.types.map((type) => `\`${type}\``).join(', '),
  MAX_HEADER: String(config.commit.maxHeaderLength),
  VERIFY: script(config, 'verify'),
  VERIFY_FAST: script(config, 'verify:fast'),
  VERIFY_CHANGED: script(config, 'verify:changed'),
  VERIFY_STAGED: script(config, 'verify:staged'),
  PM: pm,
  PR: script(config, 'pr'),
  E2E: script(config, 'test:e2e'),
  EXEC: PACKAGE_MANAGERS[pm].exec,
  SCREENSHOT_DIR: config.e2e.screenshotDir,
};
const browser = config.e2e.requireScreenshots;
// The sections that only apply where the product is seen in a browser.
values.ROUTES_RULE = [
  config.e2e.pageRoutes && " Each page route is opened by a spec (`page.goto('/route')`).",
  config.e2e.apiRoutesCommand && ' Each API path in the OpenAPI schema is called by a spec (`request.get(`${API_URL}/path`)`).',
].filter(Boolean).join('');
values.SPEC_UPDATE_RULE = config.e2e.requireSpecUpdate
  ? ' Verify fails a branch that changes app code and no spec under `e2e/`. Only a person waives it, with an `E2E-Not-Needed: <reason>` commit trailer.'
  : '';
values.E2E_SKILL_ROW = browser
  ? '| `e2e-tests` | Whenever a change touches what a user sees or what the API returns, and whenever verify reports an e2e problem. It keeps the Playwright suite complete: every route covered, specs updated with the code, axe and screenshots, no flaky tests. Project notes are in `.claude/skills/e2e-tests/e2e.md`. |\n'
  : '';
values.BROWSER_RULE = browser ? fill(template('AGENTS.browser.md'), values) : '';
values.BROWSER_STEP = browser ? ' Everything a user can see has a Playwright test and a screenshot.' : '';
values.SCREENSHOTS_SECTION = browser ? template('pull_request_screenshots.md') : '';
// The coding standards: written once, then the project's to edit.
const STANDARD_DOCS = [
  ['typescript', !['flutter', 'dart', 'php', 'python'].includes(preset)],
  ['react-native', preset === 'react-native'],
  ['python', python.length > 0],
  ['dart', dart.length > 0],
  ['php', php.length > 0],
].filter(([, wanted]) => wanted).map(([name]) => `docs/agents/standards/${name}.md`);
values.STANDARDS = `\nCode follows the project's standards: ${STANDARD_DOCS.map((path) => `\`${path}\``).join(' and ')}. Read the one for the language you change before you write code, and hold new code to it.\n`;

// Replaces the managed block, or adds it to a file that has none. `fresh` is the whole
// file for a project that doesn't have one yet.
function upsertBlock(path, block, fresh) {
  if (!has(path)) {
    write(path, fresh);
    log('create', path);
    return;
  }
  const current = read(path);
  if (BLOCK.test(current)) {
    write(path, current.replace(BLOCK, () => block));
    log('update', `${path} (the managed block; the rest is untouched)`);
  } else {
    write(path, `${current.trimEnd()}\n\n${block}`);
    log('update', `${path} (add the managed block at the end; the rest is untouched)`);
  }
}

const agentsBlock = fill(template('AGENTS.block.md'), values);
upsertBlock('AGENTS.md', agentsBlock, template('AGENTS.skeleton.md').replace('{{BLOCK}}\n', () => agentsBlock));

let claudeBlock = fill(template('CLAUDE.block.md'), values);
if (has('CLAUDE.md') && /^@AGENTS\.md\s*$/m.test(read('CLAUDE.md').replace(BLOCK, ''))) {
  // The project already imports AGENTS.md itself.
  claudeBlock = claudeBlock.replace('@AGENTS.md\n\n', '');
}
upsertBlock('CLAUDE.md', claudeBlock, `# Claude Code notes\n\n${claudeBlock}`);

// --- the Claude Code skills ------------------------------------------------------------------
// A skill's SKILL.md is the harness's: it carries a marker and is replaced on every run. A
// skill of the same name that the project wrote itself has no marker, and is kept.
const MANAGED_SKILL = '<!-- hiro-harness:managed';
for (const skill of ['verify-app', 'maintain-docs', 'harness-setup', ...(browser ? ['e2e-tests'] : [])]) {
  const path = `.claude/skills/${skill}/SKILL.md`;
  const existed = has(path);
  if (existed && !read(path).includes(MANAGED_SKILL)) {
    log('keep', `${path} (the project's own skill of that name)`);
    notes.push(`The project already has its own "${skill}" skill, so the harness's was not written. To take the harness's, remove ${path} and run init again.`);
    continue;
  }
  write(path, fill(template(`skills/${skill}/SKILL.md`), values));
  log(existed ? 'update' : 'create', path);
}
// The engineering skill: its SKILL.md plus folders read on demand, all the harness's.
const ENGINEERING = '.claude/skills/engineering';
if (has(`${ENGINEERING}/SKILL.md`) && !read(`${ENGINEERING}/SKILL.md`).includes(MANAGED_SKILL)) {
  log('keep', `${ENGINEERING} (the project's own skill of that name)`);
  notes.push('The project already has its own "engineering" skill, so the harness\'s was not written.');
} else {
  const existed = has(ENGINEERING);
  for (const file of filesUnder(join(TEMPLATES, 'skills/engineering'))) write(`${ENGINEERING}/${file}`, fill(template(`skills/engineering/${file}`), values));
  log(existed ? 'update' : 'create', `${ENGINEERING}/ (playbooks, methods and principles)`);
}
const VERIFIER_AGENT = '.claude/agents/independent-verifier.md';
if (has(VERIFIER_AGENT) && !read(VERIFIER_AGENT).includes(MANAGED_SKILL)) {
  log('keep', `${VERIFIER_AGENT} (the project's own agent of that name)`);
} else {
  const existed = has(VERIFIER_AGENT);
  write(VERIFIER_AGENT, fill(template('independent-verifier.md'), values));
  log(existed ? 'update' : 'create', VERIFIER_AGENT);
}
if (!config.review?.independentVerdict) notes.push(`To require an independent verdict before a pull request, set "review": { "independentVerdict": true } in ${CONFIG_FILE}.`);
for (const path of STANDARD_DOCS) createOnce(path, template(`standards/${path.split('/').pop()}`));
if (browser) createOnce('.claude/skills/e2e-tests/e2e.md', template('skills/e2e-tests/e2e.md'));
// The project's half of verify-app: how this app is started, signed in to and inspected.
const APP_NOTES = '.claude/skills/verify-app/app.md';
if (!has(APP_NOTES)) {
  notes.push(`Fill in ${APP_NOTES}: how to start this app, who to sign in as, and how to read what an action saved. The verify-app skill reads it before it drives anything.`);
}
createOnce(APP_NOTES, template('skills/verify-app/app.md'));
// The feature map: one recipe per thing a user can do, the project's to write.
createOnce('.claude/skills/verify-app/features/README.md', template('skills/verify-app/features/README.md'));

// --- .claude/settings.json and its launcher ---------------------------------------------------
// Every hook runs `node .claude/harness-hook.mjs <name>`: a committed launcher that runs the
// installed package, and knows what to do in a checkout that doesn't have it yet. Plain
// node, so the commands need no POSIX shell tests.
const installCommand = PACKAGE_MANAGERS[pm].install;
const LAUNCHER = '.claude/harness-hook.mjs';
const existedLauncher = has(LAUNCHER);
write(LAUNCHER, fill(template('harness-hook.mjs'), { INSTALL: installCommand }));
log(existedLauncher ? 'update' : 'create', `${LAUNCHER} (runs the installed package for each Claude Code hook)`);
const run = (name) => `node "\${CLAUDE_PROJECT_DIR:-.}/${LAUNCHER}" ${name}`;
const entry = (command, extra) => ({ type: 'command', command, ...extra });
const OURS = {
  SessionStart: [{ hooks: [entry(run('session-start'), { timeout: 30 })] }],
  UserPromptSubmit: [{ hooks: [entry(run('user-prompt'), { timeout: 10 })] }],
  PreToolUse: [
    { matcher: 'Bash', hooks: [entry(run('bash-guard'), { timeout: 10 })] },
    { matcher: 'Write|Edit|MultiEdit', hooks: [entry(run('edit-guard'), { timeout: 10 })] },
  ],
  Stop: [{ hooks: [entry(run('stop'), { timeout: 1800, statusMessage: 'Running verify on what this session changed...' })] }],
  SubagentStop: [{ hooks: [entry(run('subagent-stop'), { timeout: 1800, statusMessage: 'Running verify in the worktree of this agent...' })] }],
};

const hadSettings = has(SETTINGS);
const settings = hadSettings ? readJson(SETTINGS) : {};
settings.hooks ??= {};
const isOurs = (hook) => /node_modules\/hiro-harness\/|\.claude\/harness-hook\.mjs/.test(String(hook.command ?? ''));
for (const [event, groups] of Object.entries(OURS)) {
  // Drop an earlier init's entries, keep everyone else's, then add the current ones.
  const others = (settings.hooks[event] ?? [])
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !isOurs(hook)) }))
    .filter((group) => group.hooks.length > 0);
  settings.hooks[event] = [...others, ...groups];
}
// A headless session (`claude -p`) has nobody to ask, so the verifier's commands are allowed
// by name. Reading history, one throwaway folder and this package's own checks: nothing here
// commits, pushes or opens a pull request.
const CLI = 'node node_modules/hiro-harness/bin/hiro-harness.mjs';
const WORK = '/tmp/hiro-harness/*';
const IN_FOLDER = { pnpm: 'pnpm --dir', npm: 'npm --prefix', yarn: 'yarn --cwd', bun: 'bun --cwd' }[pm];
const VERIFIER_ALLOW = [
  ...['git status', 'git rev-parse', 'git merge-base', 'git log', 'git diff', 'git show', `${CLI} verify`, `${CLI} verdict`, `${CLI} doctor`, `${CLI} blast-radius`].map((command) => `Bash(${command}:*)`),
  ...['add --detach', 'remove'].map((action) => `Bash(git worktree ${action} ${WORK})`),
  // Installing the base's packages, exactly as CI does; anything else is the project's to allow.
  `Bash(${IN_FOLDER} ${WORK} ${PACKAGE_MANAGERS[pm].ci.replace(/^\S+ /, '')})`,
  ...['/tmp', '/private/tmp'].flatMap((dir) => [`Read(/${dir}/hiro-harness/**)`, `Edit(/${dir}/hiro-harness/**)`]),
];
if (config.review?.independentVerdict) {
  const decided = [...(settings.permissions?.allow ?? []), ...(settings.permissions?.ask ?? []), ...(settings.permissions?.deny ?? [])];
  const missing = VERIFIER_ALLOW.filter((rule) => !decided.includes(rule));
  if (missing.length > 0) settings.permissions = { ...settings.permissions, allow: [...(settings.permissions?.allow ?? []), ...missing] };
}
// Claude Code starts an agent's worktree from the default branch, without this task's commits.
if (settings.worktree?.baseRef === undefined) settings.worktree = { ...settings.worktree, baseRef: 'head' };
write(SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
log(hadSettings ? 'update' : 'create', `${SETTINGS} (the harness hooks, what the independent verifier may run, and agent worktrees that start from your HEAD; other settings and hooks are untouched)`);

// --- the pull request template, CI and the area-docs starter ---------------------------------
if (has(PR_TEMPLATE)) {
  const headed = (heading) => new RegExp(`^##\\s+${heading}\\s*$`, 'im').test(read(PR_TEMPLATE));
  const missing = ['Acceptance criteria', 'AI review', ...(browser ? ['Screenshots'] : []), ...(config.pr?.requireTestSteps ? ['Test steps'] : [])].filter((heading) => !headed(heading));
  if (!headed('Blast radius')) {
    if (headed('Affected boundaries')) {
      notes.push(`${PR_TEMPLATE}: rename "## Affected boundaries" to "## Blast radius". \`${script(config, 'pr')}\` still accepts the old heading, with a note, but expects a "Safe because:" line under the new one (the engineering skill's blast-radius method).`);
    } else {
      missing.push('Blast radius');
    }
  }
  if (missing.length > 0) {
    notes.push(`${PR_TEMPLATE} is the project's own and is kept, but \`${script(config, 'pr')}\` needs these sections in a PR body: ${missing.map((heading) => `"## ${heading}"`).join(', ')}. Add them to the template (the harness's version is node_modules/${PACKAGE}/templates/pull_request_template.md).`);
  }
}
createOnce(PR_TEMPLATE, fill(template('pull_request_template.md'), values));

const nodeVersion = nodeVersionSetting(target, pkg);
const setupNode = (cache) => `      - uses: actions/setup-node@v4\n        with:\n          ${nodeVersion}${cache ? `\n          cache: ${cache}` : ''}`;
const setup = {
  pnpm: `      - uses: pnpm/action-setup@v4\n${setupNode('pnpm')}`,
  npm: setupNode('npm'),
  yarn: setupNode('yarn'),
  bun: `      - uses: oven-sh/setup-bun@v2\n${setupNode()}`,
}[pm];
// Playwright is often a dependency of its own workspace package (e2e/): install the browser
// and collect the results there.
const e2eDir = workspacePackageDirs(target).find(({ pkg }) => ({ ...pkg.dependencies, ...pkg.devDependencies })['@playwright/test'])?.dir;
const inE2e = e2eDir ? `\n        working-directory: ${e2eDir}` : '';
const browsers = browser ? `\n      - name: Playwright browsers${inE2e}\n        run: ${PACKAGE_MANAGERS[pm].exec} playwright install --with-deps chromium` : '';
const resultDirs = [...(e2eDir ? [`${e2eDir}/`] : []), ''].flatMap((dir) => [`${dir}test-results/`, `${dir}playwright-report/`]);
const artifacts = browser
  ? `\n      - name: Screenshots and traces\n        if: always()\n        uses: actions/upload-artifact@v4\n        with:\n          name: playwright\n          path: |\n${resultDirs.map((dir) => `            ${dir}`).join('\n')}\n          if-no-files-found: ignore`
  : '';
// Python services run their steps through uv.
const uv = python.some((project) => project.uv) ? '\n      - uses: astral-sh/setup-uv@v6' : '';
const others = python.filter((project) => !project.uv && pythonSteps(project).length > 0);
const languages = [others.length > 0 && ciSetup.pip(others), dart.length > 0 && ciSetup.dart(dart), php.length > 0 && ciSetup.php(php)].filter(Boolean).map((part) => `\n${part}`).join('');
const hadWorkflow = has(VERIFY_WORKFLOW);
createOnce(VERIFY_WORKFLOW, fill(template('verify.workflow.yml'), { ...values, SETUP: `${setup}${uv}${languages}\n      - run: ${PACKAGE_MANAGERS[pm].ci}${browsers}`, ARTIFACTS: artifacts }));
if (hadWorkflow) {
  // The project's file, so only what would leave a branch unchecked is changed.
  const text = read(VERIFY_WORKFLOW);
  const missing = missingBranches(text, ciBranches(config));
  if (missing.length > 0) {
    write(VERIFY_WORKFLOW, withBranches(text, ciBranches(config)));
    log('update', `${VERIFY_WORKFLOW} (runs for ${missing.join(', ')} too, from branches in ${CONFIG_FILE})`);
  }
  const moving = movingNodeVersion(text);
  if (moving) notes.push(`${VERIFY_WORKFLOW} runs on "${moving}", which changes when a new Node comes out. Pin it: \`${nodeVersion}\`.`);
} else {
  for (const { file, scripts } of repeatedWork(target, config.verify.steps.map((step) => /^(?:pnpm|npm|yarn|bun) run ([\w:.-]+)/.exec(step.run)?.[1]).filter(Boolean))) {
    notes.push(`${file} already runs ${scripts.join(', ')} on pull requests, and ${VERIFY_WORKFLOW} runs them again. Drop them there, or move the "verify" and "gate" jobs into that file and delete ${VERIFY_WORKFLOW}. Keep the job named gate.`);
  }
}
createOnce('docs/agents/README.md', template('agents-README.md'));

// --- package.json ----------------------------------------------------------------------------
const wanted = {
  verify: 'hiro-harness verify',
  'verify:changed': 'hiro-harness verify --changed',
  'verify:staged': 'hiro-harness verify --staged',
  'verify:fast': 'hiro-harness verify --fast',
  pr: 'hiro-harness pr',
  promote: 'hiro-harness promote',
};
// Runs on every install, so a fresh clone gets the git hooks switched on. Plain git, so a
// production install or a Docker build without the package (or without .git) still passes.
const PREPARE = `git config core.hooksPath ${HOOKS_PATH} || exit 0`;
if (config.hooks === 'githooks') wanted.prepare = PREPARE;
pkg.scripts ??= {};
// The pre-0.4 prepare script needed the package installed; replace it.
const replaced = pkg.scripts.prepare === 'hiro-harness setup' && wanted.prepare ? ['prepare'] : [];
if (replaced.length > 0) delete pkg.scripts.prepare;
const added = Object.keys(wanted).filter((name) => !(name in pkg.scripts));
for (const name of added) pkg.scripts[name] = wanted[name];
if (added.length > 0 || madePackage) {
  write('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
  log('update', `package.json (${replaced.length > 0 ? 'replace' : 'add'} scripts: ${added.join(', ')})`);
}
for (const [name, command] of Object.entries(wanted)) {
  if (pkg.scripts[name] === command) continue;
  notes.push(
    name === 'prepare'
      ? `package.json already has a "prepare" script. Add \`${PREPARE}\` to it (after a \`;\`), so a fresh clone gets the git hooks switched on.`
      : `package.json already has a "${name}" script that is not the harness's. The harness's messages and docs say \`${script(config, name)}\`, so point "${name}" at \`${command}\`${name.startsWith('verify') ? ` (the old gate can become a step in ${CONFIG_FILE})` : ''}.`,
  );
}
for (const { name, suggest } of PRESETS[preset]) {
  if (config.verify.steps.some((step) => step.run === `${pm} run ${name}`) && !pkg.scripts[name]) {
    notes.push(`verify runs \`${pm} run ${name}\`, and package.json has no "${name}" script, so verify fails until it does. A usual one for this stack: "${name}": "${suggest}". Or edit the step in ${CONFIG_FILE}.`);
  }
}
if (browser) {
  if (!dependencies['@playwright/test']) {
    notes.push(`This is a web app, so the harness requires Playwright tests with screenshots, and @playwright/test is not installed. Add it (${PACKAGE_MANAGERS[pm].exec === 'npx' ? 'npm init playwright@latest' : `${pm} create playwright`}), keep the specs under e2e/, and make sure test-results/ is in .gitignore.`);
  }
}
const harnessSpec = String({ ...pkg.dependencies, ...pkg.devDependencies }[PACKAGE] ?? '');
if (/^(github:|git\+|git@|https:\/\/github\.com)/.test(harnessSpec)) {
  notes.push(`${PACKAGE} is installed from git (${harnessSpec}). If that repository is private, CI needs a HARNESS_TOKEN secret: a fine-grained token with read access to its contents. A public one needs nothing.`);
}
if (pm === 'pnpm' && !pkg.packageManager) {
  notes.push('CI installs pnpm from package.json\'s "packageManager" field, which is missing. Add it, for example "packageManager": "pnpm@<version>".');
}

if (otherLanguage && !(has('.gitignore') && /^\/?node_modules\/?\s*$/m.test(read('.gitignore')))) {
  write('.gitignore', `${has('.gitignore') ? `${read('.gitignore').trimEnd()}\n` : ''}node_modules/\n`);
  log('update', '.gitignore (node_modules/, where the harness is installed)');
}

// --- the git hooks ---------------------------------------------------------------------------
// The shims in .githooks/ are the harness's and are rewritten every run. What switches them
// on depends on the mode.
if (config.hooks !== 'none') {
  for (const hook of GIT_HOOKS) {
    const path = `${HOOKS_PATH}/${hook}`;
    const existed = has(path);
    write(path, fill(template('githooks/shim.sh'), { HOOK: hook, INSTALL: installCommand }));
    if (!dryRun) chmodSync(join(target, path), 0o755);
    if (!existed) log('create', path);
  }
}
if (config.hooks === 'githooks') {
  if (!currentHooksPath || currentHooksPath === LEGACY_HOOKS_PATH) {
    if (!dryRun) git(hooksPathArgs(target));
    log('set', `git config core.hooksPath ${HOOKS_PATH}`);
  } else if (currentHooksPath !== HOOKS_PATH) {
    notes.push(`This repository already uses git hooks from "${currentHooksPath}", so the harness's are not switched on. Run \`hiro-harness init --hooks integrate\` to call them from there.`);
  }
} else if (config.hooks === 'lefthook') {
  // lefthook installs its hooks into the git dir's hooks folder, which a core.hooksPath would
  // hide, so the harness's own setting is handed over. One the project chose is left alone.
  if (currentHooksPath === HOOKS_PATH || currentHooksPath === LEGACY_HOOKS_PATH) {
    if (!dryRun) git(['config', '--unset', 'core.hooksPath']);
    log('unset', `git config core.hooksPath (lefthook runs the hooks now)`);
  } else if (currentHooksPath) {
    notes.push(`core.hooksPath is "${currentHooksPath}", which hides lefthook's hooks. Remove it once you have moved those hooks into lefthook.yml: git config --unset core.hooksPath`);
  }
  if (!lefthook) {
    write('lefthook.yml', template('lefthook.yml'));
    log('create', 'lefthook.yml');
  } else {
    const file = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml'].find(has);
    const text = read(file);
    const absent = GIT_HOOKS.filter((hook) => !text.includes(`${HOOKS_PATH}/${hook}`));
    if (absent.length > 0) notes.push(`${file} does not call the harness's ${absent.join(', ')}. Add them as templates/lefthook.yml in the hiro-harness package shows.`);
  }
  notes.push(
    `Install lefthook's git hooks in this checkout: ${pm} exec lefthook install. The lefthook package does it on every install once ${pm === 'pnpm' ? 'pnpm may run its build script (add "lefthook" to pnpm.onlyBuiltDependencies in package.json)' : 'it is a dev dependency'}.`,
  );
} else if (config.hooks === 'integrate') {
  if (husky) {
    for (const hook of GIT_HOOKS) {
      const path = `.husky/${hook}`;
      const line = `sh ${HOOKS_PATH}/${hook} "$@"`;
      const current = has(path) ? read(path) : '';
      if (current.includes(`${HOOKS_PATH}/${hook}`)) continue;
      write(path, current ? `${current.trimEnd()}\n${line}\n` : `${line}\n`);
      if (!dryRun) chmodSync(join(target, path), 0o755);
      log(current ? 'update' : 'create', `${path} (calls ${HOOKS_PATH}/${hook})`);
    }
  } else if (lefthook) {
    notes.push(`lefthook runs this repository's git hooks. Add the harness's to lefthook.yml:\n${GIT_HOOKS.map((hook) => `      ${hook}:\n        commands:\n          hiro-harness:\n            run: sh ${HOOKS_PATH}/${hook}${hook === 'commit-msg' ? ' {1}' : ''}${hook === 'pre-push' ? '\n            use_stdin: true' : ''}`).join('\n')}`);
  } else if (currentHooksPath) {
    notes.push(`Git hooks come from "${currentHooksPath}". Add one line to each of ${GIT_HOOKS.map((hook) => `${currentHooksPath}/${hook}`).join(', ')}: \`sh ${HOOKS_PATH}/<hook-name> "$@"\`.`);
  }
}

// --- the test baseline -----------------------------------------------------------------------
if (!has(BASELINE_FILE)) {
  const scan = scanTests(target, config);
  // Specs written before the harness arrived are recorded, not failed: the screenshot rule
  // holds every new spec, and this list only gets shorter.
  const exempt = browser ? { screenshotExempt: scan.withoutScreenshot } : {};
  if (config.e2e.requireAxe) exempt.axeExempt = scan.withoutAxe;
  // Routes no spec visits yet are recorded the same way. The API's need its app to import;
  // when it doesn't yet, verify reports that instead.
  if (config.e2e.pageRoutes || config.e2e.apiRoutesCommand) {
    const coverage = isRepo || !dryRun ? routeCoverage(target, config) : { missing: [], error: null };
    exempt.routesExempt = coverage.missing;
    if (coverage.error) notes.push(`The API's routes could not be read: ${coverage.error}. Verify reads them through e2e.apiRoutesCommand in ${CONFIG_FILE}.`);
    if (coverage.missing.length > 0) notes.push(`${coverage.missing.length} routes have no e2e spec yet. They are listed as exempt in ${BASELINE_FILE}; every new route needs one, and a route leaves the list when a spec visits it.`);
  }
  if (scan.withoutAxe.length > 0 && config.e2e.requireAxe) {
    notes.push(`${scan.withoutAxe.length} existing Playwright specs capture a screenshot and run no axe check. They are listed as exempt in ${BASELINE_FILE}; every new spec must run one.`);
  }
  // Only what a person decides lives here; the test counts are measured at the base branch.
  write(BASELINE_FILE, `${JSON.stringify({ ...exempt, drops: [] }, null, 2)}\n`);
  if (browser && scan.withoutScreenshot.length > 0) {
    notes.push(`${scan.withoutScreenshot.length} existing Playwright specs capture no screenshot. They are listed as exempt in ${BASELINE_FILE}; every new spec must capture one, and a spec leaves the list when it gains one.`);
  }
  // Test files are listed through git, so a dry run on a folder that isn't a repository
  // yet can't count them.
  const counted = isRepo || !dryRun ? `${scan.testFiles} test files, ${scan.testCases} test cases today` : 'counted once the repository exists';
  log('create', `${BASELINE_FILE} (recorded drops and screenshot exemptions; ${counted})`);
  if (scan.skips.length > 0) {
    notes.push(`${scan.skips.length} tests are skipped or focused with no recorded reason, so verify fails until each is fixed or carries \`// harness-allow: <reason>\`. Run \`${script(config, 'verify')}\` for the list.`);
  }
}

if (['biome.json', 'biome.jsonc', '.prettierrc', '.prettierrc.json', 'prettier.config.js', 'prettier.config.mjs'].some(has)) {
  notes.push(`This project has a formatter. Run it once over ${CONFIG_FILE}, ${BASELINE_FILE} and ${SETTINGS}: they are the project's files now and were written as plain two-space JSON.`);
}
const branchExists = (branch) => git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).ok || git(['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`]).ok;
if (!branchExists(config.branches.base)) {
  notes.push(`The base branch "${config.branches.base}" doesn't exist yet, and issue branches are cut from it: create and push it, or set branches.base in ${CONFIG_FILE}.`);
}
const missingProtected = config.branches.protected.filter((branch) => branch !== config.branches.base && !branchExists(branch));
if (missingProtected.length > 0) {
  notes.push(`Protected branches that don't exist yet: ${missingProtected.join(', ')}. They are guarded once they exist; remove any this project won't use from branches.protected in ${CONFIG_FILE}.`);
}

console.log(`hiro-harness ${VERSION} ${dryRun ? 'DRY RUN, nothing was written, for' : 'set up in'} ${target}\npreset: ${preset}   package manager: ${pm}\n`);
console.log(report.map((line) => `  ${line}`).join('\n'));
if (notes.length > 0) console.log(`\nBefore the first issue:\n${notes.map((note) => `  - ${note}`).join('\n')}`);
console.log(
  '\nNext:\n' +
    '  1. Fill in the project sections of AGENTS.md: what this is, layout, conventions that look like bugs. (Claude Code: /harness-setup does this and 2.)\n' +
    `  2. Run \`${PACKAGE_MANAGERS[pm].exec} hiro-harness doctor\`, then \`${script(config, 'verify')}\` until it exits 0.\n` +
    `  3. Commit what init wrote: ${CONFIG_FILE}, ${BASELINE_FILE}, AGENTS.md, CLAUDE.md, .claude/, ${config.hooks === 'none' ? '' : `${HOOKS_PATH}/, `}${config.hooks === 'integrate' && husky ? '.husky/, ' : ''}.github/, docs/agents/, package.json and the lockfile.\n` +
    '  4. In GitHub, protect the protected branches and require the "gate" check.',
);
