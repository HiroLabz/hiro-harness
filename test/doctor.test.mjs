import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO, harness, local, project, readJson, scratch, writeJson } from './support.mjs';

test('doctor reports every problem at once with its fix', () => {
  const cwd = project();
  const config = readJson(cwd, 'harness.config.json');
  config.verify.steps.push({ name: 'test', run: 'pnpm run test' });
  writeJson(cwd, 'harness.config.json', config);
  const result = harness(cwd, 'doctor');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /✗ scripts: .*"test".*\n\s+fix: /);
  assert.match(result.stdout, /✗ playwright: .*\n\s+fix: /, 'a web app needs @playwright/test');
  assert.match(result.stdout, /✓ installed/);
});

test('doctor --json is machine-readable', () => {
  const cwd = project({ dependencies: { fastify: '5.0.0' } });
  const result = harness(cwd, 'doctor', ['--json']);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true, result.stdout);
  assert.equal(result.status, 0);
  const ids = report.checks.map((check) => check.id);
  for (const id of ['node', 'git', 'installed', 'config', 'hooks-path', 'scripts', 'base-branch', 'gh']) assert.ok(ids.includes(id), id);
  assert.equal(report.checks.find((check) => check.id === 'scripts').ok, true);
});

test('doctor outside a project says what to do', () => {
  const result = local(scratch(), 'doctor');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /✗ config: .*harness\.config\.json/);
});

test('--help and --version', () => {
  const cwd = scratch();
  const version = local(cwd, '--version');
  assert.equal(version.status, 0);
  // The version comes from package.json, so a release bump never needs a test edit.
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);
  assert.equal(version.stdout.trim(), readJson(REPO, 'package.json').version);
  const help = local(cwd, '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /install/);
  assert.match(help.stdout, /doctor/);
  const initHelp = local(cwd, 'init', ['--help']);
  assert.equal(initHelp.status, 0);
  assert.match(initHelp.stdout, /usage: hiro-harness init/);
});

test('doctor checks that lefthook calls the shims', () => {
  const cwd = project({ before: (dir) => writeFileSync(join(dir, 'lefthook.yml'), 'pre-commit:\n  commands:\n    lint:\n      run: biome check\n') });
  const missing = harness(cwd, 'doctor');
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /✗ hooks-path: lefthook\.yml does not call .*pre-commit, commit-msg, pre-push/);
  writeFileSync(join(cwd, 'lefthook.yml'), ['pre-commit', 'commit-msg', 'pre-push'].map((hook) => `${hook}:\n  commands:\n    hiro-harness:\n      run: sh .githooks/${hook}\n${hook === 'pre-push' ? '      use_stdin: true\n' : ''}`).join(''));
  assert.match(harness(cwd, 'doctor').stdout, /✓ hooks-path/);
});
