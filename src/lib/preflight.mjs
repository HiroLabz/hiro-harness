// Everything that has to be true for the harness to work in a checkout, as a list of checks.
// `doctor` prints them, `install` runs them after `init`, and the harness-setup skill reads
// them as JSON. Each check says what is wrong and the command or edit that fixes it, and
// all of them run: a person sees every problem at once, not one per attempt.
import { allDependencies, pythonProjects, workspacePackageDirs } from './detect.mjs';
import { VERIFY_WORKFLOW, ciBranches, lowestMajor, missingBranches, movingNodeVersion } from './ci.mjs';
import { dartProjects, phpProjects } from './projects.mjs';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE, HOOKS_PATH, LEGACY_HOOKS_PATH, loadConfig } from './config.mjs';

export const PACKAGE_MANAGERS = {
  pnpm: { lockfile: 'pnpm-lock.yaml', install: 'pnpm install', ci: 'pnpm install --frozen-lockfile', exec: 'pnpm exec', add: (spec, workspace) => `pnpm add -D${workspace ? ' -w' : ''} ${spec}` },
  npm: { lockfile: 'package-lock.json', install: 'npm install', ci: 'npm ci', exec: 'npx', add: (spec) => `npm install -D ${spec}` },
  // Yarn 1 refuses to add at a workspace root without -W; Yarn 2+ has no such flag.
  yarn: { lockfile: 'yarn.lock', install: 'yarn install', ci: 'yarn install --frozen-lockfile', exec: 'yarn', add: (spec, workspace, classic) => `yarn add -D${workspace && classic ? ' -W' : ''} ${spec}` },
  bun: { lockfile: 'bun.lock', install: 'bun install', ci: 'bun install --frozen-lockfile', exec: 'bunx', add: (spec) => `bun add -d ${spec}` },
};

export const GIT_HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

// From the `packageManager` field, else the lockfile, else pnpm.
export function detectPackageManager(root) {
  const declared = readJson(join(root, 'package.json'))?.packageManager;
  const named = typeof declared === 'string' ? declared.split('@')[0] : '';
  if (PACKAGE_MANAGERS[named]) return named;
  const byLockfile = Object.keys(PACKAGE_MANAGERS).find((name) => existsSync(join(root, PACKAGE_MANAGERS[name].lockfile)));
  if (byLockfile) return byLockfile;
  if (existsSync(join(root, 'bun.lockb'))) return 'bun';
  // No JavaScript here yet: npm comes with Node, so there is nothing more to install.
  return existsSync(join(root, 'package.json')) ? 'pnpm' : 'npm';
}

export const isYarnPnp = (root) => existsSync(join(root, '.pnp.cjs')) || existsSync(join(root, '.pnp.js'));

function run(root, command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), missing: result.error?.code === 'ENOENT' };
}

function executable(path) {
  if (process.platform === 'win32') return existsSync(path);
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Where the git hooks are switched on: our shims, or calls to them from husky.
function hooksPathCheck(root, configured) {
  const value = run(root, 'git', ['config', '--get', 'core.hooksPath']).out;
  if (configured === 'none') return { ok: true, message: 'git hooks are switched off in harness.config.json ("hooks": "none")' };
  if (configured === 'lefthook') {
    const file = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml'].find((name) => existsSync(join(root, name)));
    if (!file) return { ok: false, message: 'harness.config.json says lefthook runs the git hooks, but there is no lefthook.yml', fix: 'hiro-harness init --hooks lefthook' };
    const text = readFileSync(join(root, file), 'utf8');
    const absent = GIT_HOOKS.filter((hook) => !text.includes(`${HOOKS_PATH}/${hook}`));
    if (absent.length > 0) return { ok: false, message: `${file} does not call the harness's ${absent.join(', ')}`, fix: 'add them as hiro-harness/templates/lefthook.yml shows' };
    if (value) return { ok: false, message: `core.hooksPath is "${value}", which hides lefthook's hooks`, fix: 'git config --unset core.hooksPath, then pnpm exec lefthook install' };
    const hook = run(root, 'git', ['rev-parse', '--git-path', 'hooks/pre-commit']).out;
    const installed = hook && existsSync(join(root, hook)) && readFileSync(join(root, hook), 'utf8').includes('lefthook');
    return installed
      ? { ok: true, message: `lefthook runs the harness's git hooks (${file})` }
      : { ok: false, message: 'lefthook has not installed the git hooks in this checkout, so no hook runs', fix: 'pnpm exec lefthook install' };
  }
  if (configured === 'integrate') {
    const lefthookFile = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml'].find((name) => existsSync(join(root, name)));
    if (lefthookFile && !existsSync(join(root, '.husky'))) {
      const text = readFileSync(join(root, lefthookFile), 'utf8');
      const absent = GIT_HOOKS.filter((hook) => !text.includes(`${HOOKS_PATH}/${hook}`));
      // pre-push reads the refs being pushed on stdin, which lefthook passes only on request.
      if (absent.length === 0 && !/use_stdin:\s*true/.test(text)) {
        return { ok: false, message: `${lefthookFile} runs the harness's pre-push without use_stdin: true, so it sees no refs and checks nothing`, fix: `add "use_stdin: true" under the hiro-harness pre-push command in ${lefthookFile}` };
      }
      return absent.length === 0
        ? { ok: true, message: `${lefthookFile} calls the harness's git hooks` }
        : { ok: false, message: `${lefthookFile} does not call the harness's ${absent.join(', ')}`, fix: `add them to ${lefthookFile}: hiro-harness init prints the snippet` };
    }
    const missing = GIT_HOOKS.filter((hook) => {
      const path = join(root, '.husky', hook);
      return existsSync(join(root, '.husky')) && !(existsSync(path) && readFileSync(path, 'utf8').includes(`${HOOKS_PATH}/${hook}`));
    });
    return missing.length === 0
      ? { ok: true, message: `git hooks run through the project's own hook manager (${value || 'husky/lefthook'})` }
      : { ok: false, message: `.husky/ does not call the harness's ${missing.join(', ')}`, fix: 'hiro-harness init (it appends the calls)' };
  }
  if (value === HOOKS_PATH) return { ok: true, message: `core.hooksPath is ${HOOKS_PATH}` };
  if (value === LEGACY_HOOKS_PATH) return { ok: false, message: `core.hooksPath is the old ${LEGACY_HOOKS_PATH}`, fix: 'hiro-harness init (it moves the hooks to .githooks)' };
  return {
    ok: false,
    message: value ? `core.hooksPath is "${value}", so the harness's git hooks never run` : 'core.hooksPath is not set, so the git hooks are off in this checkout',
    fix: value ? 'hiro-harness init --hooks integrate' : `git config core.hooksPath ${HOOKS_PATH}`,
  };
}

// Windows runs package.json scripts in cmd.exe, which knows neither `./tool` nor `NAME=x cmd`.
export const needsPosixShell = (command) => /(?:^|&&|\|\||;)\s*(?:\.\/|[A-Za-z_]\w*=\S*\s+\S|sh\s|export\s)/.test(command ?? '');

export function checks(root, { platform = process.platform } = {}) {
  const results = [];
  const add = (id, level, ok, message, fix) => results.push({ id, level, ok, message, ...(fix && !ok && { fix }) });

  const major = Number(process.versions.node.split('.')[0]);
  add('node', 'error', major >= 20, `node ${process.versions.node}${major >= 20 ? '' : ', and the harness needs 20 or later'}`, 'install Node 20 or later (nvm install 22)');

  const gitVersion = run(root, 'git', ['--version']);
  add('git', 'error', gitVersion.ok, gitVersion.ok ? gitVersion.out : 'git is not installed', 'install git');

  const config = loadConfig(root);
  add('config', 'error', !config.error, config.error ? config.error : `${CONFIG_FILE} loads`, 'hiro-harness install (or hiro-harness init) at the repository root');
  const pm = config.packageManager ?? detectPackageManager(root);
  const pmInfo = PACKAGE_MANAGERS[pm] ?? PACKAGE_MANAGERS.pnpm;

  const bin = join(root, 'node_modules/hiro-harness/bin/hiro-harness.mjs');
  add('installed', 'error', existsSync(bin), existsSync(bin) ? 'hiro-harness is installed in node_modules' : 'hiro-harness is not in node_modules', pmInfo.install);

  add('yarn-pnp', 'error', !isYarnPnp(root), isYarnPnp(root) ? 'Yarn Plug\'n\'Play has no node_modules, and every hook runs the harness from there' : 'not Yarn Plug\'n\'Play', 'add "nodeLinker: node-modules" to .yarnrc.yml, then yarn install');

  if (config.error) return results;

  const hooks = hooksPathCheck(root, config.hooks);
  add('hooks-path', 'error', hooks.ok, hooks.message, hooks.fix);
  if (config.hooks !== 'none') {
    const shims = GIT_HOOKS.filter((hook) => !executable(join(root, HOOKS_PATH, hook)));
    add('hook-shims', 'error', shims.length === 0, shims.length === 0 ? `${HOOKS_PATH}/ has ${GIT_HOOKS.join(', ')}` : `missing or not executable in ${HOOKS_PATH}/: ${shims.join(', ')}`, 'hiro-harness init');
  }

  const settings = readJson(join(root, '.claude/settings.json'));
  const wired = JSON.stringify(settings?.hooks ?? {}).includes('harness-hook.mjs');
  add('claude-settings', 'error', wired, wired ? '.claude/settings.json runs the harness hooks' : '.claude/settings.json has no harness hooks', 'hiro-harness init');

  const scripts = readJson(join(root, 'package.json'))?.scripts ?? {};
  const missing = (config.verify.steps ?? [])
    .map((step) => /^(?:pnpm|npm|yarn|bun) run ([\w:.-]+)/.exec(step.run ?? '')?.[1])
    .filter((name) => name && !scripts[name]);
  add('scripts', 'error', missing.length === 0, missing.length === 0 ? 'every verify step has its package.json script' : `verify runs scripts package.json does not have: ${missing.map((name) => `"${name}"`).join(', ')}`, `add the scripts to package.json, or change the steps in ${CONFIG_FILE}`);

  if (platform === 'win32') {
    const posix = Object.keys(scripts).filter((name) => (config.verify.steps ?? []).some((step) => (step.run ?? '').includes(`run ${name}`)) && needsPosixShell(scripts[name]));
    const shell = process.env.npm_config_script_shell || run(root, 'npm.cmd', ['config', 'get', 'script-shell']).out.replace(/^null$/, '');
    add('script-shell', 'warn', posix.length === 0 || Boolean(shell), posix.length === 0 || shell ? 'the verify scripts run in this shell' : `these scripts need a POSIX shell, and Windows runs them in cmd.exe: ${posix.join(', ')}`, 'set npm_config_script_shell to Git Bash, for example C:\\Program Files\\Git\\bin\\bash.exe');
  }

  if ((config.verify.steps ?? []).some((step) => /^uv\s/.test(step.run ?? ''))) {
    const uv = run(root, 'uv', ['--version']).ok;
    add('uv', 'error', uv, uv ? 'uv is installed, for the Python steps' : 'verify has Python steps that run uv, and uv is not on the PATH', 'install uv: https://docs.astral.sh/uv/getting-started/installation/');
  }

  for (const [tool, pattern, fix] of [
    ['poetry', /\bpoetry run\b/, 'install Poetry: https://python-poetry.org/docs/#installation'],
    ['flutter', /\bflutter (?:analyze|test)\b/, 'install Flutter: https://docs.flutter.dev/get-started/install'],
    ['dart', /\bdart (?:format|analyze|test)\b/, 'install Dart: https://dart.dev/get-dart'],
    ['php', /\bphp vendor\/bin\//, 'install PHP and Composer, then composer install'],
  ]) {
    if (!(config.verify.steps ?? []).some((step) => pattern.test(step.run ?? ''))) continue;
    const found = run(root, tool, ['--version']).ok;
    add(tool, 'error', found, found ? `${tool} is installed, for its steps` : `verify has steps that run ${tool}, and it is not on the PATH`, fix);
  }

  const base = config.branches.base;
  const hasBase = run(root, 'git', ['rev-parse', '--verify', '-q', `refs/heads/${base}`]).ok || run(root, 'git', ['rev-parse', '--verify', '-q', `refs/remotes/origin/${base}`]).ok;
  add('base-branch', 'error', hasBase, hasBase ? `base branch "${base}" exists` : `base branch "${base}" does not exist yet`, `git branch ${base} && git push -u origin ${base}, or set branches.base in ${CONFIG_FILE}`);

  if (config.e2e.requireScreenshots) {
    // In a workspace, Playwright is usually a dependency of its own package (e2e/).
    const has = Boolean(allDependencies(root)['@playwright/test']) || existsSync(join(root, 'node_modules/@playwright/test'));
    add('playwright', 'error', has, has ? '@playwright/test is installed' : 'this is a web app, so verify needs Playwright tests with screenshots, and @playwright/test is not installed', pm === 'npm' ? 'npm init playwright@latest' : `${pm} create playwright`);
  }

  if (config.e2e.requireAxe) {
    const axe = Boolean(allDependencies(root)['@axe-core/playwright']);
    add('axe', 'error', axe, axe ? '@axe-core/playwright is installed, for the axe check in every spec' : 'verify requires an axe check in every spec with a screenshot, and @axe-core/playwright is not installed', axeFix(root));
  }

  // The standards ask for strict settings; these say when a project has drifted from them.
  for (const { dir, pkg } of [{ dir: '.', pkg: readJson(join(root, 'package.json')) }, ...workspacePackageDirs(root)]) {
    if (!pkg) continue;
    const tsconfig = readJson(join(root, dir, 'tsconfig.json'));
    if (!tsconfig) continue;
    const options = tsconfig.compilerOptions ?? {};
    const wanted = ['strict', 'noUncheckedIndexedAccess', 'noImplicitOverride', 'noFallthroughCasesInSwitch'].filter((key) => options[key] !== true);
    const where = dir === '.' ? 'tsconfig.json' : `${dir}/tsconfig.json`;
    add(`tsconfig:${dir}`, 'warn', wanted.length === 0, wanted.length === 0 ? `${where} is strict` : `${where} does not set ${wanted.join(', ')}`, 'set them to true in compilerOptions (docs/agents/standards/typescript.md), then fix what the compiler reports');
    const eslint = ['eslint.config.mjs', 'eslint.config.js', 'eslint.config.ts'].map((name) => join(root, dir, name)).find(existsSync);
    if (eslint) {
      const typed = /strictTypeChecked|recommendedTypeChecked|projectService/.test(readFileSync(eslint, 'utf8'));
      add(`eslint:${dir}`, 'warn', typed, typed ? `${dir === '.' ? '' : `${dir}/`}ESLint lints with type information` : `${dir === '.' ? '' : `${dir}/`}ESLint has no type-checked rules`, 'add typescript-eslint strictTypeChecked with parserOptions.projectService (docs/agents/standards/typescript.md)');
    }
  }
  for (const project of pythonProjects(root)) {
    if (!existsSync(join(root, project.dir, 'pyproject.toml'))) continue;
    const text = readFileSync(join(root, project.dir, 'pyproject.toml'), 'utf8');
    const where = project.dir === '.' ? 'pyproject.toml' : `${project.dir}/pyproject.toml`;
    if (project.ruff) {
      const selects = /^\s*(?:extend-)?select\s*=/m.test(text);
      add(`ruff:${project.dir}`, 'warn', selects, selects ? `${where} selects its Ruff rules` : `${where} runs Ruff with its default rules only`, 'add the [tool.ruff.lint] select list from docs/agents/standards/python.md');
    }
    if (project.pytest) {
      const floor = /--cov-fail-under|fail_under\s*=/.test(text);
      add(`coverage:${project.dir}`, 'warn', floor, floor ? `${where} sets a coverage floor` : `${where} has no coverage floor`, 'add pytest-cov and --cov-fail-under to [tool.pytest.ini_options] addopts (docs/agents/standards/python.md)');
    }
  }

  for (const project of dartProjects(root)) {
    const where = project.dir === '.' ? 'analysis_options.yaml' : `${project.dir}/analysis_options.yaml`;
    add(`analysis:${project.dir}`, 'warn', project.strict, project.strict ? `${where} is strict` : `${where} does not set strict-casts`, 'set the strict modes from docs/agents/standards/dart.md');
  }
  for (const project of phpProjects(root)) {
    const where = project.dir === '.' ? 'composer.json' : `${project.dir}/composer.json`;
    const analysed = project.phpstan || project.psalm;
    add(`php-analysis:${project.dir}`, 'warn', analysed, analysed ? `${where} has static analysis` : `${where} has no static analysis`, 'composer require --dev phpstan/phpstan (larastan/larastan for Laravel), see docs/agents/standards/php.md');
  }

  const gh = run(root, 'gh', ['auth', 'status']);
  add('gh', 'warn', gh.ok, gh.missing ? 'the GitHub CLI is not installed; only `pr` needs it' : gh.ok ? 'gh is signed in' : 'gh is not signed in; only `pr` needs it', gh.missing ? 'install gh (https://cli.github.com)' : 'gh auth login');

  if (pm === 'pnpm') {
    const declared = Boolean(readJson(join(root, 'package.json'))?.packageManager);
    add('package-manager-field', 'warn', declared, declared ? 'package.json declares packageManager' : 'CI installs pnpm from package.json\'s "packageManager" field, which is missing', 'add "packageManager": "pnpm@<version>" to package.json');
  }
  const workflow = existsSync(join(root, VERIFY_WORKFLOW));
  add('workflow', 'warn', workflow, workflow ? '.github/workflows/verify.yml exists' : 'no CI workflow: nothing is the authority', 'hiro-harness init');
  if (workflow) {
    const text = readFileSync(join(root, VERIFY_WORKFLOW), 'utf8');
    const missing = missingBranches(text, ciBranches(config));
    add('workflow-branches', 'warn', missing.length === 0, missing.length === 0 ? 'CI runs for every protected branch' : `${VERIFY_WORKFLOW} does not run for ${missing.join(', ')}, so nothing checks those branches`, 'hiro-harness init (it adds them)');
    const moving = movingNodeVersion(text);
    add('workflow-node', 'warn', !moving, moving ? `${VERIFY_WORKFLOW} runs on "${moving}", which changes when a new Node comes out` : 'CI pins its Node version', "pin it: node-version: '24', or node-version-file: .nvmrc");
  }
  return results;
}

// @axe-core/playwright 4.14 needs Node 22.12, which a project that promises an older Node
// cannot install with engine-strict on.
function axeFix(root) {
  const oldest = lowestMajor(readJson(join(root, 'package.json'))?.engines?.node);
  const pin = oldest !== null && oldest < 22 ? ` (package.json allows Node ${oldest}, and 4.14 needs 22.12 or later: add @axe-core/playwright@~4.13.0)` : '';
  return `add @axe-core/playwright as a dev dependency of the package that holds the e2e specs${pin}`;
}
