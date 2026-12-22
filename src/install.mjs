// `hiro-harness install`: adds the harness to an app. Run it from the app, before the
// package is a dependency:
//
//   npx github:HiroLabz/hiro-harness install          (or: pnpm dlx, bunx)
//
// It detects what it can, asks about the rest (in a terminal), adds the dev dependency with
// the app's package manager, then runs the *installed* copy's `init` and `doctor`, so what
// gets written always matches the version the app now depends on. With `--setup claude` it
// then hands over to Claude Code's harness-setup skill for what only the code knows.
//
//   --yes                 take every detected default; needed without a terminal
//   --dry-run             print the plan and what init would write; change nothing
//   --preset P --pm M --base B --hooks H     answer a question up front
//   --package SPEC        the dependency to add (default: this version from GitHub, or
//                         file:<checkout> when run from a local checkout)
//   --issue CU-86abc123       on a protected branch, first cut feature/CU-86abc123-adopt-hiro-harness
//   --setup auto|claude   finish by hand (doctor's list), or with Claude Code
//   --no-install          the package is already in node_modules
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS } from './lib/config.mjs';
import { sameFolder } from './lib/git.mjs';
import { detect, hasOtherLanguage, notAProject } from './lib/detect.mjs';
import { PACKAGE_MANAGERS } from './lib/preflight.mjs';
import { ask, choose, closePrompts } from './lib/prompt.mjs';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OWN = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
const PRESETS = {
  nextjs: 'Next.js app (types, lint, tests, build, Playwright with screenshots)',
  'react-vite': 'Vite web app: React, Vue, Svelte (same, with vite build)',
  node: 'Node server or tool (types, lint, tests, build)',
  'react-native': 'React Native / Expo app (types, lint, tests)',
  flutter: 'Flutter app (format, analyze, tests)',
  dart: 'Dart package or server (format, analyze, tests)',
  php: 'PHP app, Laravel included (Pint or PHP-CS-Fixer, PHPStan or Psalm, Pest or PHPUnit)',
  python: 'Python project: uv, Poetry or pip (Ruff, ty or mypy, pytest)',
  library: 'A package other code depends on (types, lint, tests, build)',
};
const HOOK_MODES = {
  githooks: 'the harness switches its own git hooks on (core.hooksPath .githooks)',
  integrate: 'call them from the hook manager the project already has (husky, lefthook)',
  none: 'no git hooks; CI still holds the rules',
};
const SETUP_MODES = {
  claude: 'Claude Code finishes it: fills AGENTS.md, adds missing scripts, runs verify until green',
  auto: 'I will finish it myself from the doctor list',
};

const args = process.argv.slice(2);
const VALUE_OPTIONS = ['--preset', '--pm', '--base', '--hooks', '--package', '--issue', '--setup'];
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
function die(message, code = 1) {
  closePrompts();
  console.error(`hiro-harness install: ${message}`);
  process.exit(code);
}
const positional = args.filter((arg, index) => !arg.startsWith('--') && !VALUE_OPTIONS.includes(args[index - 1]));
const target = resolve(positional[0] ?? '.');
const yes = args.includes('--yes') || args.includes('-y');
const dryRun = args.includes('--dry-run');
const interactive = Boolean(process.stdin.isTTY) && !yes;

// --- before any question: what would make the install fail ----------------------------------
const wrongPlace = notAProject(target);
if (wrongPlace) die(wrongPlace);
const noPackage = !existsSync(join(target, 'package.json'));
if (noPackage && !hasOtherLanguage(target)) {
  die(`${target} has no package.json, pubspec.yaml, composer.json, pyproject.toml or requirements.txt. Scaffold the app first (create-next-app, npm create vite, create-expo-app, your server starter), then run install there.`);
}
const found = detect(target);
if (found.yarnPnp) {
  die('this project uses Yarn Plug\'n\'Play, which has no node_modules, and every harness hook runs from there. Add "nodeLinker: node-modules" to .yarnrc.yml, run yarn install, then install again.');
}
const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: target, encoding: 'utf8' });
if (top.status === 0 && !sameFolder(top.stdout.trim(), target)) {
  die(`run install at the repository root: ${top.stdout.trim()}. In a monorepo the harness is a dependency of the root.`);
}

// --- the answers --------------------------------------------------------------------------
const insideNodeModules = realpathSync(PACKAGE_ROOT).split(sep).includes('node_modules');
const defaultSpec = insideNodeModules ? `${OWN.repository ?? 'github:HiroLabz/hiro-harness'}#v${OWN.version}` : `file:${realpathSync(PACKAGE_ROOT)}`;
const answers = {
  preset: option('--preset') ?? found.stack,
  pm: option('--pm') ?? found.pm,
  base: option('--base') ?? found.base,
  hooks: option('--hooks') ?? found.hooks,
  setup: option('--setup') ?? (found.hasClaude ? 'claude' : 'auto'),
  spec: option('--package') ?? defaultSpec,
  issue: option('--issue'),
};
const check = (name, value, allowed) => {
  if (!allowed.includes(value)) die(`unknown ${name} "${value}". Use one of: ${allowed.join(', ')}.`);
};

if (interactive) {
  console.log(`hiro-harness ${OWN.version}: setting up ${target}\nPress Enter to take the default shown for each question.`);
  const menu = (table) => Object.entries(table).map(([value, label]) => ({ value, label: `${value}: ${label}` }));
  if (!option('--preset')) answers.preset = await choose('What kind of app is this?', menu(PRESETS), answers.preset);
  if (!option('--pm')) answers.pm = await choose('Which package manager does it use?', Object.keys(PACKAGE_MANAGERS).map((value) => ({ value })), answers.pm);
  if (!option('--base')) answers.base = await ask('Which branch are issue branches cut from and merged into?', answers.base, (value) => (/^[\w./-]+$/.test(value) ? null : 'A branch name: letters, digits, / . - _'));
  if (!option('--hooks')) answers.hooks = await choose('How should the git hooks be switched on?', menu(HOOK_MODES), answers.hooks);
  if (!answers.issue && found.hasCommits && DEFAULTS.branches.protected.includes(found.branch)) {
    answers.issue = (await ask(`You are on "${found.branch}", a protected branch. The issue id for adopting the harness, to cut its branch (Enter to skip):`, '', (value) => (!value || new RegExp(`^(?:${DEFAULTS.issuePattern})$`).test(value) ? null : 'An issue id like CU-86abc123, or Enter to skip.'))) || undefined;
  }
  if (!option('--setup')) answers.setup = await choose('Who finishes the setup?', menu(SETUP_MODES), answers.setup);
  closePrompts();
}
check('--preset', answers.preset, Object.keys(PRESETS));
check('--pm', answers.pm, Object.keys(PACKAGE_MANAGERS));
check('--hooks', answers.hooks, [...Object.keys(HOOK_MODES), 'auto']);
check('--setup', answers.setup, Object.keys(SETUP_MODES));
if (answers.issue && !new RegExp(`^(?:${DEFAULTS.issuePattern})$`).test(answers.issue)) die(`--issue "${answers.issue}" is not an issue id like CU-86abc123.`);

const manager = PACKAGE_MANAGERS[answers.pm];
const yarnClassic = (() => {
  if (answers.pm !== 'yarn') return false;
  const declared = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')).packageManager;
  if (typeof declared === 'string' && declared.startsWith('yarn@')) return declared.startsWith('yarn@1.');
  const version = spawnSync('yarn', ['--version'], { cwd: target, encoding: 'utf8' });
  return version.status !== 0 || (version.stdout ?? '').trim().startsWith('1.');
})();
const addCommand = manager.add(answers.spec, (answers.pm === 'pnpm' || answers.pm === 'yarn') && found.workspace, yarnClassic);
const adoptBranch = answers.issue ? `${DEFAULTS.branches.types[0]}/${answers.issue}-adopt-hiro-harness` : null;
const onProtected = found.hasCommits && DEFAULTS.branches.protected.includes(found.branch);
const plan = [
  `  app stack:        ${answers.preset}`,
  `  package manager:  ${answers.pm}${found.workspace ? ' (workspace root)' : ''}`,
  `  base branch:      ${answers.base}`,
  `  git hooks:        ${answers.hooks}${found.husky ? ' (husky found)' : found.lefthook ? ' (lefthook found)' : ''}`,
  `  setup:            ${answers.setup}`,
  `  dependency:       ${args.includes('--no-install') ? '(already installed)' : addCommand}`,
  ...(adoptBranch && onProtected ? [`  branch:           git switch -c ${adoptBranch}`] : []),
].join('\n');

if (!interactive && !yes && !dryRun) {
  console.log(`hiro-harness ${OWN.version} would set up ${target} like this:\n\n${plan}\n\nThere is no terminal to ask in. Run again with --yes to go ahead with this, or answer up front with --preset, --pm, --base, --hooks and --setup.`);
  process.exit(2);
}
console.log(`\nhiro-harness ${OWN.version}${dryRun ? ' DRY RUN' : ''}: setting up ${target}\n\n${plan}\n`);

const initArgs = [target, '--preset', answers.preset, '--pm', answers.pm, '--base', answers.base, '--hooks', answers.hooks];
const node = (script, scriptArgs, options = {}) => spawnSync(process.execPath, [script, ...scriptArgs], { cwd: target, stdio: 'inherit', ...options });

if (dryRun) {
  // Nothing is installed yet, so this copy shows what init would write.
  const result = node(join(PACKAGE_ROOT, 'bin/hiro-harness.mjs'), ['init', ...initArgs, '--dry-run']);
  process.exit(result.status ?? 1);
}

// --- 1. the adoption branch ----------------------------------------------------------------
if (onProtected && adoptBranch) {
  const switched = spawnSync('git', ['switch', '-c', adoptBranch], { cwd: target, stdio: 'inherit' });
  if (switched.status !== 0) die(`could not create the branch ${adoptBranch}.`);
}

// --- 2. the dependency ---------------------------------------------------------------------
if (!args.includes('--no-install')) {
  // The package managers look upwards for a package.json, so the app gets its own first.
  if (noPackage) writeFileSync(join(target, 'package.json'), '{\n  "private": true\n}\n');
  console.log(`\n$ ${addCommand}`);
  const added = spawnSync(addCommand, { cwd: target, stdio: 'inherit', shell: true });
  if (added.status !== 0) {
    die(
      `\`${addCommand}\` failed; its output is above. If it couldn't fetch the harness and the repository is private, check that git can reach it (gh auth status, or an SSH key). ` +
        'Another source can be passed with --package (a tag, a tarball URL, file:<path>).',
    );
  }
}
const installedBin = join(target, 'node_modules/hiro-harness/bin/hiro-harness.mjs');
if (!existsSync(installedBin)) {
  die(`node_modules/hiro-harness is missing after the install. Run \`${manager.install}\` and then \`${manager.exec} hiro-harness init\`.`);
}

// --- 3. init and doctor, from the installed copy -------------------------------------------
console.log('');
const initialised = node(installedBin, ['init', ...initArgs]);
if (initialised.status !== 0) die('init failed; its message is above.');
console.log('\n--- doctor');
const doctor = node(installedBin, ['doctor']);

const steps = [];
if (onProtected && !adoptBranch) {
  steps.push(`You are on "${found.branch}", which only changes by pull request. Put this on the issue's branch before committing: git switch -c ${DEFAULTS.branches.types[0]}/<ISSUE-ID>-adopt-hiro-harness`);
}
if (doctor.status !== 0) steps.push('doctor found things to fix (above). Each ✗ line has its fix.');

// --- 4. who finishes it --------------------------------------------------------------------
const handOff = 'claude "/harness-setup"';
if (answers.setup === 'claude') {
  const claudeOnPath = found.hasClaude;
  if (process.stdin.isTTY && process.stdout.isTTY && claudeOnPath) {
    console.log(`\nHanding over to Claude Code: ${handOff}\n`);
    const handed = spawnSync('claude', ['/harness-setup'], { cwd: target, stdio: 'inherit' });
    process.exit(handed.status ?? 0);
  }
  steps.push(claudeOnPath ? `Finish the setup with Claude Code: ${handOff}` : `Install Claude Code, then finish the setup with: ${handOff}`);
} else {
  steps.push(`Work through doctor's list (\`${manager.exec} hiro-harness doctor\`), or let Claude Code do it: ${handOff}`);
}
console.log(`\nNext:\n${steps.map((step, index) => `  ${index + 1}. ${step}`).join('\n')}`);
process.exit(0);
