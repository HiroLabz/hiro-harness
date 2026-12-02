import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO, addPackage, commitAll, git, local, readJson, scratch, writeJson } from './support.mjs';

// An app as a person has it before the harness: a package.json, a commit on main.
function app({ dependencies = { next: '16.0.0' }, before } = {}) {
  const cwd = scratch();
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'config', 'user.email', 'test@example.com');
  writeJson(cwd, 'package.json', { name: 'app', private: true, scripts: {}, dependencies });
  before?.(cwd);
  writeFileSync(join(cwd, '.gitignore'), 'node_modules/\n');
  assert.equal(commitAll(cwd, 'chore: start the app').status, 0);
  return cwd;
}

test('install without a terminal and without --yes prints the plan and exits 2', () => {
  const cwd = app();
  const result = local(cwd, 'install');
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /app stack: +nextjs/);
  assert.match(result.stdout, /package manager: +pnpm/);
  assert.match(result.stdout, /base branch: +development/);
  assert.match(result.stdout, /--yes/);
  assert.ok(!existsSync(join(cwd, 'harness.config.json')));
});

test('install --yes --no-install sets the project up and runs doctor', () => {
  const cwd = app({ dependencies: { fastify: '5.0.0' } });
  addPackage(cwd);
  const result = local(cwd, 'install', ['--yes', '--no-install', '--setup', 'auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readJson(cwd, 'harness.config.json').preset, 'node');
  assert.ok(existsSync(join(cwd, '.claude/skills/harness-setup/SKILL.md')));
  assert.match(result.stdout, /doctor: FAILED/, 'a new app has scripts to add, and doctor says which');
  assert.match(result.stdout, /claude "\/harness-setup"/);
});

test('a pnpm workspace is detected and gets -w', () => {
  const cwd = app({ before: (dir) => writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'web'\n") });
  const result = local(cwd, 'install', ['--yes', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /pnpm add -D -w file:/);
  assert.match(result.stdout, new RegExp(`file:${REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'a local checkout installs as file:');
});

test('workspaces come from pnpm-workspace.yaml', () => {
  const cwd = app({
    dependencies: {},
    before: (dir) => {
      writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'web'\n  - \"services/*\"\n");
      mkdirSync(join(dir, 'web'));
      writeJson(dir, 'web/package.json', { name: 'web', dependencies: { next: '16.0.0' } });
    },
  });
  const result = local(cwd, 'install', ['--yes', '--dry-run']);
  assert.match(result.stdout, /app stack: +nextjs/);
});

test('a Vite React app gets the react-vite preset', () => {
  const cwd = app({ dependencies: { react: '19.0.0', vite: '7.0.0' } });
  addPackage(cwd);
  assert.equal(local(cwd, 'install', ['--yes', '--no-install', '--setup', 'auto']).status, 0);
  const config = readJson(cwd, 'harness.config.json');
  assert.equal(config.preset, 'react-vite');
  assert.equal(config.e2e.requireScreenshots, true);
});

test('on main with --issue, install cuts the adoption branch first', () => {
  const cwd = app();
  addPackage(cwd);
  local(cwd, 'install', ['--yes', '--no-install', '--issue', 'ABC-9', '--setup', 'auto']);
  assert.equal(git(cwd, 'branch', '--show-current').stdout.trim(), 'feature/ABC-9-adopt-hiro-harness');
});

test('on main without --issue, install says how to commit what it wrote', () => {
  const cwd = app();
  addPackage(cwd);
  const result = local(cwd, 'install', ['--yes', '--no-install', '--setup', 'auto']);
  assert.match(result.stdout, /git switch -c feature\/<ISSUE-ID>-adopt-hiro-harness/);
});

test('Yarn PnP is refused with the fix', () => {
  const cwd = app({ before: (dir) => writeFileSync(join(dir, '.pnp.cjs'), '') });
  const result = local(cwd, 'install', ['--yes']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /nodeLinker: node-modules/);
});

test('a development branch is the default base, else the remote default', () => {
  const withDevelopment = app();
  git(withDevelopment, 'branch', 'development');
  assert.match(local(withDevelopment, 'install', ['--yes', '--dry-run']).stdout, /base branch: +development/);

  const plain = app();
  const remote = scratch('harness-remote-');
  git(remote, 'init', '-q', '--bare');
  git(plain, 'remote', 'add', 'origin', remote);
  git(plain, 'push', '-q', 'origin', 'main');
  git(plain, 'remote', 'set-head', 'origin', 'main');
  assert.match(local(plain, 'install', ['--yes', '--dry-run']).stdout, /base branch: +main/);
});

test('a repository on main alone is told which protected branches are missing, not to create its base', () => {
  const cwd = app();
  const remote = scratch('harness-remote-');
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  git(cwd, 'push', '-q', 'origin', 'main');
  git(cwd, 'remote', 'set-head', 'origin', 'main');
  const result = local(cwd, 'install', ['--yes', '--dry-run']);
  assert.match(result.stdout, /Protected branches that don't exist yet: staging, development/);
  assert.doesNotMatch(result.stdout, /Issue branches are cut from "main": create it/);
});

test('a Yarn 1 workspace root adds with -W', () => {
  const cwd = app({
    before: (dir) => {
      writeJson(dir, 'package.json', { name: 'app', private: true, workspaces: ['web'], packageManager: 'yarn@1.22.22', dependencies: {} });
      writeFileSync(join(dir, 'yarn.lock'), '');
    },
  });
  assert.match(local(cwd, 'install', ['--yes', '--dry-run']).stdout, /yarn add -D -W file:/);
});
