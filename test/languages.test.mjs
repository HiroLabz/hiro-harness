import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { commentProblems } from '../src/lib/comments.mjs';
import { DEFAULTS } from '../src/lib/config.mjs';
import { detectStack } from '../src/lib/detect.mjs';
import { testLanguage } from '../src/lib/languages.mjs';
import { isTestFile, isVendored, unexplainedSkips } from '../src/lib/tests-scan.mjs';
import { git, local, read, readJson, scratch } from './support.mjs';

const put = (cwd, files) => { for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), body); } };
const repo = (files) => { const cwd = scratch(); git(cwd, 'init', '-q', '-b', 'main'); put(cwd, files); return cwd; };
const steps = (cwd) => Object.fromEntries(readJson(cwd, 'harness.config.json').verify.steps.map((step) => [step.name, step.run]));
const init = (cwd) => { const result = local(cwd, 'init'); assert.equal(result.status, 0, result.stderr); return result.stdout; };
const FLUTTER = 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\ndev_dependencies:\n  flutter_test:\n    sdk: flutter\n';

test('tests and skips are read in Dart and PHP', () => {
  const dart = "void main() {\n  test('a', () {});\n  testWidgets('b', (t) async {}, skip: true);\n  blocTest<A, B>('c', build: x);\n  test('d', () {}, skip: false);\n  latest(1);\n}\n";
  assert.equal(testLanguage('a_test.dart').cases(dart), 4);
  assert.deepEqual(unexplainedSkips(dart, 'a_test.dart').map(({ line }) => line), [3]);
  const unit = "<?php\nclass ATest {\n  public function testOne(): void { $this->markTestSkipped('x'); }\n  #[Test]\n  public function two(): void {}\n  /** @test */\n  public function three() {}\n  #[Test]\n  public function testFour() {}\n  private function helper() {}\n}\n";
  assert.equal(testLanguage('ATest.php').cases(unit), 4);
  assert.deepEqual(unexplainedSkips(unit, 'ATest.php').map(({ line }) => line), [3]);
  const pest = "<?php\nit('a', fn () => expect(1)->toBe(1));\ntest('b', function () {})->skip('later');\n// harness-allow: upstream bug\nit('c', fn () => 1)->todo();\n";
  assert.equal(testLanguage('ATest.php').cases(pest), 3);
  assert.deepEqual(unexplainedSkips(pest, 'ATest.php').map(({ line }) => line), [3]);
  for (const path of ['test/a_test.dart', 'tests/Feature/ATest.php']) assert.ok(isTestFile(path, DEFAULTS), path);
  for (const path of ['lib/a.dart', 'app/Test.txt', 'app/Latest.php']) assert.ok(!isTestFile(path, DEFAULTS), path);
  assert.ok(isVendored('api/vendor/x/ATest.php'));
});

test('the comments rule reads Dart and PHP', () => {
  const files = { 'a.dart': '// TODO x\n// ignore: unused\nfinal a = 1; // fine', 'a.php': '<?php\n# FIXME x\n/** @phpstan-ignore-next-line */\n#[Test]\n$x = 1; // ok' };
  const found = commentProblems(new Map(Object.entries(files).map(([file, body]) => [file, new Set(body.split('\n').map((_, i) => i + 1))])), (file) => files[file]);
  assert.deepEqual(found.map(({ file, line }) => `${file}:${line}`), ['a.dart:1', 'a.dart:2', 'a.php:2', 'a.php:3']);
});

test('a Flutter repository needs no package.json of its own', () => {
  const cwd = repo({ 'pubspec.yaml': FLUTTER, 'integration_test/app_test.dart': 'void main() {}\n' });
  init(cwd);
  assert.deepEqual(steps(cwd), { 'flutter:format': 'dart format --output=none --set-exit-if-changed .', 'flutter:analyze': 'flutter analyze', 'flutter:test': 'flutter test' });
  const { preset, e2e, packageManager } = readJson(cwd, 'harness.config.json');
  assert.equal(preset, 'flutter');
  assert.equal(packageManager, 'npm');
  assert.equal(e2e.requireSpecUpdate, true);
  assert.ok(new RegExp(e2e.specPattern).test('integration_test/app_test.dart'));
  assert.equal(readJson(cwd, 'package.json').private, true);
  assert.match(read(cwd, '.gitignore'), /node_modules\//);
  assert.match(read(cwd, '.github/workflows/verify.yml'), /flutter-action@v2[\s\S]*flutter pub get/);
  assert.ok(existsSync(join(cwd, 'docs/agents/standards/dart.md')));
  assert.ok(!existsSync(join(cwd, 'docs/agents/standards/typescript.md')));
});

test('Dart, PHP and each Python runner get their steps', () => {
  const dart = repo({ 'pubspec.yaml': 'name: x\ndev_dependencies:\n  test: ^1.0.0\n' });
  init(dart);
  assert.equal(steps(dart)['dart:analyze'], 'dart analyze --fatal-infos');

  const laravel = repo({ 'composer.json': JSON.stringify({ require: { php: '^8.2|^8.3', 'laravel/framework': '^12' }, 'require-dev': { 'laravel/pint': '1', 'larastan/larastan': '3', 'pestphp/pest': '3', 'phpunit/phpunit': '11' } }), 'package.json': JSON.stringify({ private: true, scripts: { build: 'vite build', dev: 'vite' }, devDependencies: { vite: '7', 'laravel-vite-plugin': '2' } }) });
  init(laravel);
  assert.deepEqual(steps(laravel), { 'php:format': 'php vendor/bin/pint --test', 'php:analyze': 'php vendor/bin/phpstan analyse --no-progress --memory-limit=1G', 'php:test': 'php vendor/bin/pest' });
  assert.match(read(laravel, '.github/workflows/verify.yml'), /php-version: '8\.3'[\s\S]*composer install/);

  const pip = repo({ 'requirements.txt': 'flask\n', 'requirements-dev.txt': 'pytest==9\nruff>=0.1\nmypy\n' });
  init(pip);
  assert.deepEqual(steps(pip), { 'py:lint': 'python3 -m ruff check .', 'py:format': 'python3 -m ruff format --check .', 'py:typecheck': 'python3 -m mypy .', 'py:test': 'python3 -m pytest' });
  assert.match(read(pip, '.github/workflows/verify.yml'), /pip install -r requirements-dev\.txt && python3 -m pip install -r requirements\.txt/);

  const poetry = repo({ 'pyproject.toml': '[tool.poetry.group.dev.dependencies]\npytest = "^9"\n', 'poetry.lock': '' });
  init(poetry);
  assert.equal(steps(poetry)['py:test'], 'poetry run pytest');
});

test('a monorepo gets every language, and JavaScript keeps its preset', () => {
  const cwd = repo({ 'apps/mobile/pubspec.yaml': FLUTTER, 'api/composer.json': JSON.stringify({ 'require-dev': { 'phpunit/phpunit': '11' } }), 'package.json': JSON.stringify({ dependencies: { next: '16' } }), 'vendor/x/composer.json': '{}' });
  init(cwd);
  const all = steps(cwd);
  assert.equal(readJson(cwd, 'harness.config.json').preset, 'nextjs');
  assert.equal(all['apps-mobile:test'], 'cd apps/mobile && flutter test');
  assert.equal(all['api:test'], 'cd api && php vendor/bin/phpunit');
  assert.ok(all.typecheck);
  for (const [files, stack] of [[{ 'package.json': '{"dependencies":{"expo":"54"}}' }, 'react-native'], [{ 'package.json': '{"devDependencies":{"typescript":"6"}}', 'composer.json': '{}' }, 'node'], [{ 'pyproject.toml': '' }, 'python']]) assert.equal(detectStack(repo(files)), stack);
});

test('React Native holds its flows to the app', () => {
  const cwd = repo({ 'package.json': '{"dependencies":{"expo":"54"}}', '.maestro/home.yaml': 'appId: x\n' });
  init(cwd);
  const { e2e } = readJson(cwd, 'harness.config.json');
  assert.equal(e2e.requireSpecUpdate, true);
  assert.ok(new RegExp(e2e.specPattern).test('.maestro/home.yaml'));
  assert.ok(existsSync(join(cwd, 'docs/agents/standards/react-native.md')));
});

test('an empty folder is still refused', () => {
  assert.match(local(scratch(), 'install', ['--yes']).stderr, /no package\.json, pubspec\.yaml, composer\.json/);
});

test('a folder of repositories, or a home folder, is refused and left alone', () => {
  const cwd = scratch();
  put(cwd, { 'app/pubspec.yaml': FLUTTER, 'package.json': '{}' });
  git(join(cwd, 'app'), 'init', '-q');
  for (const command of [['install', ['--yes']], ['init']]) {
    const result = local(cwd, ...command);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /holds others \(app\)/);
  }
  assert.ok(!existsSync(join(cwd, '.git')));
  const home = scratch();
  put(home, { 'package.json': '{}' });
  assert.match(local(home, 'init', [], { env: { ...process.env, HOME: home } }).stderr, /not a project folder/);
});
