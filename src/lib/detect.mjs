// What kind of project is this? Read by `init` and `install`, from files only: nothing here
// runs the project's tools.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse } from 'node:path';
import { HOOKS_PATH, LEGACY_HOOKS_PATH } from './config.mjs';
import { dartProjects, phpProjects, projectDirs } from './projects.mjs';
import { detectPackageManager, isYarnPnp } from './preflight.mjs';

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() };
}

// The workspace globs: pnpm-workspace.yaml's `packages:` list, else package.json's
// `workspaces` (an array, or yarn's { packages }), else apps/* and packages/*.
export function workspaceGlobs(root) {
  const yaml = join(root, 'pnpm-workspace.yaml');
  if (existsSync(yaml)) {
    const globs = [];
    let inPackages = false;
    for (const line of readFileSync(yaml, 'utf8').split('\n')) {
      if (/^packages:\s*$/.test(line)) inPackages = true;
      else if (/^\S/.test(line)) inPackages = false;
      else if (inPackages) {
        const match = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(line);
        if (match && !match[1].startsWith('!')) globs.push(match[1]);
      }
    }
    return globs;
  }
  const workspaces = readJson(join(root, 'package.json'))?.workspaces;
  const list = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  return Array.isArray(list) ? list : ['apps/*', 'packages/*'];
}

// The package.json of every workspace package. Globs are `dir`, `dir/*` or `dir/**`.
export function workspacePackages(root) {
  return workspacePackageDirs(root).map(({ pkg }) => pkg);
}

// Each workspace package's folder and its package.json.
export function workspacePackageDirs(root) {
  const dirs = new Set();
  for (const glob of workspaceGlobs(root)) {
    const clean = glob.replace(/\/+$/, '');
    const wild = /\/\*\*?$/.test(clean);
    const base = clean.replace(/\/\*\*?$/, '');
    if (base.includes('*')) continue;
    if (!wild) {
      dirs.add(base);
      continue;
    }
    const absolute = join(root, base);
    if (!existsSync(absolute) || !statSync(absolute).isDirectory()) continue;
    for (const name of readdirSync(absolute)) dirs.add(join(base, name));
  }
  return [...dirs].map((dir) => ({ dir, pkg: readJson(join(root, dir, 'package.json')) })).filter(({ pkg }) => pkg);
}

export function allDependencies(root) {
  const pkg = readJson(join(root, 'package.json')) ?? {};
  return Object.assign({}, ...[pkg, ...workspacePackages(root)].flatMap((one) => [one.dependencies, one.devDependencies]));
}

export function detectStack(root) {
  const deps = allDependencies(root);
  if (deps.next) return 'nextjs';
  if (deps['react-native'] || deps.expo) return 'react-native';
  if (deps.vite && (deps.react || deps.vue || deps.svelte || deps['solid-js'])) return 'react-vite';
  // A repository whose root is another language's, or that has no JavaScript of its own. A
  // package.json there (Laravel's asset build, the harness itself) does not make it a Node app.
  const typescript = existsSync(join(root, 'tsconfig.json')) || Boolean(deps.typescript);
  if (!typescript) {
    const dart = dartProjects(root);
    const order = [
      ['flutter', dart.filter((project) => project.flutter)],
      ['dart', dart.filter((project) => !project.flutter)],
      ['php', phpProjects(root)],
      ['python', pythonProjects(root)],
    ].filter(([, projects]) => projects.length > 0);
    const atRoot = order.find(([, projects]) => projects.some(({ dir }) => dir === '.'));
    if (atRoot) return atRoot[0];
    if (order.length > 0 && !hasOwnScripts(root)) return order[0][0];
  }
  return 'node';
}

const hasOwnScripts = (root) => Object.keys(readJson(join(root, 'package.json'))?.scripts ?? {}).some((name) => /^(?:test|build|lint|typecheck)$/.test(name));

// A home folder, or a folder that holds other repositories, is not one project: installing
// there would create a repository around them. Returns why, or null.
export function notAProject(root) {
  const real = (path) => { try { return realpathSync.native(path); } catch { return path; } };
  const at = real(root);
  if (at === real(homedir()) || at === parse(at).root) return `${root} is not a project folder.`;
  if (git(root, ['rev-parse', '--show-toplevel']).ok) return null;
  const inside = projectDirs(root, 1).filter((dir) => dir !== '.' && existsSync(join(root, dir, '.git')));
  return inside.length > 0 ? `${root} is not a git repository and holds others (${inside.slice(0, 3).join(', ')}). Run this inside one of them.` : null;
}

// Is there anything here the harness can check without a package.json?
export const hasOtherLanguage = (root) => dartProjects(root).length + phpProjects(root).length + pythonProjects(root).length > 0;

const branchExists = (root, name) =>
  git(root, ['rev-parse', '--verify', '-q', `refs/heads/${name}`]).ok || git(root, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${name}`]).ok;

// The team's flow cuts issue branches from development. A repository without one uses its
// remote's default branch, else development (init then notes that it doesn't exist yet).
export function detectBase(root) {
  if (branchExists(root, 'development')) return 'development';
  const head = git(root, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
  if (head.ok && head.out.startsWith('origin/')) return head.out.slice('origin/'.length);
  return 'development';
}

function onPath(command) {
  const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], { encoding: 'utf8' });
  return result.status === 0;
}

export function detect(root) {
  const hooksPath = git(root, ['config', '--get', 'core.hooksPath']).out;
  const husky = existsSync(join(root, '.husky'));
  const lefthook = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml'].some((name) => existsSync(join(root, name)));
  const own = hooksPath && hooksPath !== HOOKS_PATH && hooksPath !== LEGACY_HOOKS_PATH;
  return {
    pm: detectPackageManager(root),
    workspace: existsSync(join(root, 'pnpm-workspace.yaml')) || Boolean(readJson(join(root, 'package.json'))?.workspaces),
    stack: detectStack(root),
    base: detectBase(root),
    hooks: husky || lefthook || own ? 'integrate' : 'githooks',
    husky,
    lefthook,
    yarnPnp: isYarnPnp(root),
    branch: git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).out,
    hasCommits: git(root, ['rev-parse', '--verify', '-q', 'HEAD']).ok,
    hasClaude: onPath('claude'),
  };
}

// Python projects: a pyproject.toml or requirements*.txt. uv when there is a uv.lock, Poetry
// when there is a poetry.lock, else the python3 on the PATH. Which checks they can run is
// read from the tools they list.
export function pythonProjects(root) {
  const found = [];
  for (const dir of projectDirs(root)) {
    const names = readdirSync(join(root, dir));
    const requirements = names.filter((name) => /^requirements.*\.txt$/.test(name)).sort();
    const pyproject = names.includes('pyproject.toml');
    // A requirements file alone, below the first level, is usually a tool's, not a project.
    if (!pyproject && (requirements.length === 0 || dir.includes('/'))) continue;
    const text = [...(pyproject ? ['pyproject.toml'] : []), ...requirements].map((name) => readFileSync(join(root, dir, name), 'utf8')).join('\n');
    const listed = (tool) => new RegExp(`(?:^|["'\\s])${tool}(?:[\\[<>=~!;\\s"']|$)`, 'm').test(text);
    const uv = names.includes('uv.lock');
    found.push({
      dir,
      uv,
      runner: uv ? 'uv' : names.includes('poetry.lock') ? 'poetry' : 'python',
      install: names.includes('poetry.lock') ? 'pipx install poetry && poetry install' : requirements.length > 0 ? requirements.map((name) => `python3 -m pip install -r ${name}`).join(' && ') : 'python3 -m pip install -e .',
      pytest: listed('pytest'),
      ruff: listed('ruff'),
      ty: listed('ty'),
      mypy: listed('mypy'),
    });
  }
  return found;
}

// Poetry and plain Python run inside the project's folder.
function otherPythonSteps(project) {
  const { dir } = project;
  const at = dir === '.' ? '' : `${dir}/`;
  const label = dir === '.' ? 'py' : dir.replaceAll('/', '-');
  const step = (name, tool, rest) => {
    const command = project.runner === 'poetry' ? `poetry run ${tool} ${rest}` : `python3 -m ${tool} ${rest}`;
    return { name: `${label}:${name}`, run: (dir === '.' ? command : `cd ${dir} && ${command}`).trim(), paths: [`${at}**`] };
  };
  return [
    ...(project.ruff ? [step('lint', 'ruff', 'check .'), step('format', 'ruff', 'format --check .')] : []),
    ...(project.mypy ? [step('typecheck', 'mypy', '.')] : project.ty ? [step('typecheck', 'ty', 'check')] : []),
    ...(project.pytest ? [step('test', 'pytest', '')] : []),
  ];
}

// The verify steps for one uv project. Commands that take {files} use --project, which
// keeps the working directory at the root so the paths git reports still resolve; the
// others run inside the project with --directory, where pytest and the type checker find
// their config and imports.
export function pythonSteps(project) {
  if (project.runner !== 'uv') return otherPythonSteps(project);
  const { dir } = project;
  const at = dir === '.' ? '' : `${dir}/`;
  const label = dir === '.' ? 'py' : dir.replaceAll('/', '-');
  const inside = dir === '.' ? 'uv run' : `uv run --directory ${dir}`;
  const fromRoot = dir === '.' ? 'uv run' : `uv run --project ${dir}`;
  const py = [`${at}**/*.py`];
  const steps = [];
  if (project.ruff) {
    steps.push({ name: `${label}:lint`, run: `${fromRoot} ruff check ${dir}`, changed: `${fromRoot} ruff check {files}`, staged: `${fromRoot} ruff check {files}`, paths: py });
    steps.push({ name: `${label}:format`, run: `${fromRoot} ruff format --check ${dir}`, changed: `${fromRoot} ruff format --check {files}`, staged: `${fromRoot} ruff format --check {files}`, paths: py });
  }
  if (project.ty) steps.push({ name: `${label}:typecheck`, run: `${inside} ty check`, paths: [`${at}**`] });
  else if (project.mypy) steps.push({ name: `${label}:typecheck`, run: `${inside} mypy .`, paths: [`${at}**`] });
  if (project.pytest) steps.push({ name: `${label}:test`, run: `${inside} pytest`, paths: [`${at}**`] });
  return steps;
}

// The folders whose code a user sees: the root, or each workspace package that depends on a
// web framework. Their source changes need an e2e spec change.
export function webAppDirs(root) {
  const isWeb = (pkg) => {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    return Boolean(deps.next || deps.react || deps.vue || deps.svelte || deps['solid-js']);
  };
  const dirs = workspacePackageDirs(root).filter(({ pkg }) => isWeb(pkg)).map(({ dir }) => dir);
  const rootPkg = readJson(join(root, 'package.json'));
  if (dirs.length === 0 && rootPkg && isWeb(rootPkg)) return ['.'];
  return dirs;
}

// For a uv project that runs FastAPI, the command that prints its OpenAPI document. The app
// is found from `[tool.fastapi] entrypoint`, else app/main.py or main.py.
export function openapiCommand(root, project) {
  const base = join(root, project.dir);
  const pyproject = readFileSync(join(base, 'pyproject.toml'), 'utf8');
  if (!/fastapi/i.test(pyproject)) return null;
  let entry = /^\s*entrypoint\s*=\s*["']([\w.]+):(\w+)["']/m.exec(pyproject);
  let module = entry?.[1];
  let name = entry?.[2] ?? 'app';
  if (!module) {
    if (existsSync(join(base, 'app/main.py'))) module = 'app.main';
    else if (existsSync(join(base, 'main.py'))) module = 'main';
    else return null;
  }
  const inside = project.dir === '.' ? 'uv run' : `uv run --directory ${project.dir}`;
  return `${inside} python -c "import json; from ${module} import ${name === 'app' ? 'app' : `${name} as app`}; print(json.dumps(app.openapi()))"`;
}
