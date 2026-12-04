// Shared by the test files: scratch git repositories with the package "installed" in
// node_modules, and helpers that drive it the way Claude Code, git and CI do. No network,
// no dependencies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = 'node_modules/hiro-harness/bin/hiro-harness.mjs';
export const BRANCH = 'feature/ABC-123-add-thing';

export function run(cwd, command, args, options = {}) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', ...options });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}
export const git = (cwd, ...args) => run(cwd, 'git', args);
// Runs the installed package's CLI in the project: `harness(cwd, 'verify', ['--fast'])`.
export const harness = (cwd, command, args = [], options = {}) => run(cwd, process.execPath, [join(cwd, CLI), command, ...args], options);
// Runs the CLI straight from this checkout, as `npx` would before anything is installed.
export const local = (cwd, command, args = [], options = {}) => run(cwd, process.execPath, [join(REPO, 'bin/hiro-harness.mjs'), command, ...args], options);
export const hook = (cwd, name, payload) => harness(cwd, 'hook', [name], { input: JSON.stringify({ cwd, ...payload }) });

// What a package manager does: the published files in node_modules, which git ignores.
export function addPackage(cwd) {
  const { files } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  for (const part of [...files, 'package.json']) {
    cpSync(join(REPO, part), join(cwd, 'node_modules/hiro-harness', part), { recursive: true });
  }
  writeFileSync(join(cwd, '.gitignore'), 'node_modules/\ntest-results/\ncoverage/\n');
}
export const readJson = (cwd, path) => JSON.parse(readFileSync(join(cwd, path), 'utf8'));
export const writeJson = (cwd, path, value) => writeFileSync(join(cwd, path), `${JSON.stringify(value, null, 2)}\n`);
export const read = (cwd, path) => readFileSync(join(cwd, path), 'utf8');

export function commitAll(cwd, message) {
  git(cwd, 'add', '-A');
  return git(cwd, 'commit', '-m', message);
}

export function scratch(prefix = 'harness-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

// A scratch project with the harness installed, an initial commit on main, a development
// branch, and the issue branch checked out. `check.mjs` is the one verify step: it passes
// until a test writes `fail` into the file `state`.
export function project({ dependencies = { next: '16.0.0' }, before, initArgs = [] } = {}) {
  const cwd = scratch();
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'config', 'user.email', 'test@example.com');
  writeJson(cwd, 'package.json', { name: 'demo', private: true, scripts: {}, dependencies, devDependencies: { 'hiro-harness': '0.3.0' } });
  before?.(cwd);
  addPackage(cwd);
  const installed = harness(cwd, 'init', initArgs);
  assert.equal(installed.status, 0, installed.stderr);

  writeFileSync(join(cwd, 'state'), 'pass');
  writeFileSync(join(cwd, 'check.mjs'), "import { readFileSync } from 'node:fs';\nif (readFileSync('state', 'utf8').trim() === 'fail') { console.error('CHECK-FAILED-MARKER'); process.exit(1); }\n");
  const config = readJson(cwd, 'harness.config.json');
  config.verify.steps = [{ name: 'check', run: 'node check.mjs' }];
  // The e2e rules that need app code and specs side by side are tested on their own.
  config.e2e = { ...config.e2e, requireAxe: false, requireSpecUpdate: false, pageRoutes: false, apiRoutesCommand: null };
  // The independent verdict has its own tests.
  config.review = { independentVerdict: false };
  writeJson(cwd, 'harness.config.json', config);

  const first = commitAll(cwd, 'chore: add the project and the harness');
  assert.equal(first.status, 0, first.stderr);
  git(cwd, 'branch', 'development');
  git(cwd, 'switch', '-q', '-c', BRANCH);
  return cwd;
}

// A fake `gh` on PATH: a /bin/sh launcher (a `#!node` shebang breaks when node's path has a
// space) that records its arguments and prints `reply`. GH_CONFIG_DIR is empty and the
// tokens blank, so a test can never reach the developer's real, signed-in gh.
export function ghStub(reply = '') {
  const dir = scratch('harness-gh-');
  writeFileSync(join(dir, 'reply'), reply);
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/calls"\nfor arg in "$@"; do case "$arg" in *.md) cp "$arg" "${dir}/last-body.md";; esac; done\ncat "${dir}/reply"\n`,
  );
  chmodSync(join(dir, 'gh'), 0o755);
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_CONFIG_DIR: scratch('harness-ghconfig-'), GH_TOKEN: '', GITHUB_TOKEN: '' };
  return { dir, env, calls: () => { try { return readFileSync(join(dir, 'calls'), 'utf8'); } catch { return ''; } } };
}
