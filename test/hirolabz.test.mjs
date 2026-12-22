// What hiro-harness adds to the harness it was forked from: ClickUp task ids, and Python
// (uv, pytest, ruff, ty) beside the JavaScript.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commentProblems } from '../src/lib/comments.mjs';
import { DEFAULTS, loadConfig } from '../src/lib/config.mjs';
import { branchProblem, findIssueId, issueIdFromBranch } from '../src/lib/rules.mjs';
import { isTestFile, scanTests, unexplainedSkips } from '../src/lib/tests-scan.mjs';
import { addPackage, git, harness, project, readJson, scratch, writeJson } from './support.mjs';

const config = structuredClone(DEFAULTS);

test('branches and commits take ClickUp task ids', () => {
  assert.equal(issueIdFromBranch('feature/CU-86abc123-add-login-form', config), 'CU-86abc123');
  assert.equal(issueIdFromBranch('fix/KYS-42-crash-on-empty-upload', config), 'KYS-42', 'a custom task id');
  assert.equal(branchProblem('feature/CU-86abc123-add-login-form', config), null);
  assert.match(branchProblem('feature/CU-add-login', config), /ClickUp task id/, 'a ClickUp id has a digit, so a word is not one');
  assert.match(branchProblem('feature/add-login', config), /CU-86abc123/);
  assert.equal(findIssueId('fix(api): reject empty uploads\n\nRefs: CU-86abc123', config), 'CU-86abc123');
  assert.equal(findIssueId('see KYS-42.', config), 'KYS-42');
  assert.equal(findIssueId('no task here', config), null);
});

test('pytest files are test files, and their tests and skips are read', () => {
  for (const path of ['api/tests/test_health.py', 'test_main.py', 'api/app/health_test.py']) assert.ok(isTestFile(path, config), path);
  for (const path of ['api/app/testing.py', 'api/app/main.py', 'api/conftest.py']) assert.ok(!isTestFile(path, config), path);

  const source = [
    'import pytest',
    '',
    '@pytest.mark.skip(reason="later")',
    'def test_a():',
    '    pass',
    '',
    '# harness-allow: upstream bug, filed as CU-86abc999',
    '@pytest.mark.xfail',
    'async def test_b():',
    '    pass',
    '',
    'class TestThings:',
    '    def test_c(self):',
    '        pytest.skip("no network")',
  ].join('\n');
  assert.deepEqual(unexplainedSkips(source, 'tests/test_a.py').map((skip) => skip.line), [3, 14]);
  assert.deepEqual(unexplainedSkips("it.skip('x', () => {})", 'a.test.ts').map((skip) => skip.line), [1], 'JavaScript is unchanged');
  assert.deepEqual(unexplainedSkips('@pytest.mark.skip', 'a.test.ts'), [], 'a pytest mark means nothing in JavaScript');
});

test('the comments rule reads Python comments and its check-off markers', () => {
  const files = {
    'api/app/main.py': ['x = 1  # TODO later', 'y = f()  # noqa: E501', '# harness-allow: generated code', 'z = g()  # type: ignore', 'ok = 1  # a plain note', 'msg = "TODO in a string"'].join('\n'),
  };
  const added = new Map([['api/app/main.py', new Set([1, 2, 4, 5, 6])]]);
  const found = commentProblems(added, (file) => files[file]).map((problem) => `${problem.line} ${problem.marker}`);
  assert.deepEqual(found, ['1 TODO', '2 noqa']);
});

test('init adds uv steps for a Python project beside the web app', () => {
  const cwd = scratch();
  git(cwd, 'init', '-q', '-b', 'main');
  writeJson(cwd, 'package.json', { name: 'demo', private: true, scripts: {}, dependencies: { next: '16.0.0' }, devDependencies: { 'hiro-harness': '0.4.0' } });
  mkdirSync(join(cwd, 'api/tests'), { recursive: true });
  writeFileSync(join(cwd, 'api/pyproject.toml'), '[project]\nname = "api"\ndependencies = ["fastapi[standard]>=0.1"]\n\n[dependency-groups]\ndev = [\n    "pytest>=9",\n    "ruff>=0.17",\n    "ty>=0.0.1",\n]\n');
  writeFileSync(join(cwd, 'api/uv.lock'), '');
  mkdirSync(join(cwd, 'worker'));
  writeFileSync(join(cwd, 'worker/pyproject.toml'), '[project]\nname = "worker"\n');
  addPackage(cwd);

  const init = harness(cwd, 'init');
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /worker\/ is a Python project that lists none of pytest/);

  const steps = readJson(cwd, 'harness.config.json').verify.steps;
  assert.deepEqual(steps.map((step) => step.name), ['typecheck', 'lint', 'test', 'build', 'test:e2e', 'api:lint', 'api:format', 'api:typecheck', 'api:test']);
  const byName = Object.fromEntries(steps.map((step) => [step.name, step]));
  assert.equal(byName['api:lint'].changed, 'uv run --project api ruff check {files}', '{files} are root paths, so the working directory stays at the root');
  assert.deepEqual(byName['api:lint'].paths, ['api/**/*.py']);
  assert.equal(byName['api:test'].run, 'uv run --directory api pytest');
  assert.equal(byName['api:typecheck'].run, 'uv run --directory api ty check');

  // A web app with an API: the e2e suite is held to both.
  const { e2e } = readJson(cwd, 'harness.config.json');
  assert.equal(e2e.requireAxe, true);
  assert.equal(e2e.pageRoutes, true);
  assert.equal(e2e.requireSpecUpdate, true);
  assert.deepEqual(e2e.appPaths, ['app/**', 'pages/**', 'components/**', 'src/app/**', 'src/pages/**', 'src/components/**', 'src/**/*.{tsx,jsx,vue,svelte}', 'api/**/*.py', 'worker/**/*.py'].filter((glob) => glob !== 'worker/**/*.py'));
  assert.equal(e2e.apiRoutesCommand, null, 'the API names no FastAPI entrypoint and has no app/main.py');
  for (const file of ['docs/agents/standards/typescript.md', 'docs/agents/standards/python.md', '.claude/skills/e2e-tests/SKILL.md', '.claude/skills/e2e-tests/e2e.md']) {
    assert.ok(existsSync(join(cwd, file)), file);
  }
  const agents = readFileSync(join(cwd, 'AGENTS.md'), 'utf8');
  assert.match(agents, /docs\/agents\/standards\/typescript\.md` and `docs\/agents\/standards\/python\.md/);
  assert.match(agents, /Every route has a spec\.\*\* Each page route is opened by a spec/);
  assert.match(agents, /E2E-Not-Needed: <reason>/);
  assert.doesNotMatch(agents + readFileSync(join(cwd, 'CLAUDE.md'), 'utf8') + readFileSync(join(cwd, '.claude/skills/e2e-tests/SKILL.md'), 'utf8'), /\{\{/);
  assert.match(readFileSync(join(cwd, 'CLAUDE.md'), 'utf8'), /`e2e-tests`/);
});

test('a FastAPI entrypoint gives verify the command that reads the API routes', () => {
  const cwd = scratch();
  git(cwd, 'init', '-q', '-b', 'main');
  writeJson(cwd, 'package.json', { name: 'demo', private: true, scripts: {}, dependencies: { next: '16.0.0' }, devDependencies: { 'hiro-harness': '0.4.0' } });
  mkdirSync(join(cwd, 'api/app'), { recursive: true });
  writeFileSync(join(cwd, 'api/pyproject.toml'), '[project]\nname = "api"\ndependencies = ["fastapi[standard]"]\n\n[tool.fastapi]\nentrypoint = "app.main:app"\n');
  writeFileSync(join(cwd, 'api/uv.lock'), '');
  addPackage(cwd);
  const init = harness(cwd, 'init');
  assert.equal(init.status, 0, init.stderr);
  assert.equal(readJson(cwd, 'harness.config.json').e2e.apiRoutesCommand, 'uv run --directory api python -c "import json; from app.main import app; print(json.dumps(app.openapi()))"');
});

test('the test ratchet counts pytest tests', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'api/tests'), { recursive: true });
  writeFileSync(join(cwd, 'api/tests/test_health.py'), 'def test_one():\n    pass\n\nasync def test_two():\n    pass\n\ndef helper():\n    pass\n');
  const scan = scanTests(cwd, loadConfig(cwd));
  assert.equal(scan.testFiles, 1);
  assert.equal(scan.testCases, 2);
});

test('tests inside installed packages are never counted', () => {
  const cwd = project();
  writeFileSync(join(cwd, '.gitignore'), '');
  mkdirSync(join(cwd, 'node_modules/some-lib'), { recursive: true });
  writeFileSync(join(cwd, 'node_modules/some-lib/a.test.js'), "it.skip('vendored', () => {});\n");
  mkdirSync(join(cwd, 'api/.venv/lib'), { recursive: true });
  writeFileSync(join(cwd, 'api/.venv/lib/test_x.py'), 'def test_x():\n    pass\n');
  mkdirSync(join(cwd, '.claude/skills/audit'), { recursive: true });
  writeFileSync(join(cwd, '.claude/skills/audit/validate.test.cjs'), "test('a skill of its own', () => {});\n");
  const scan = scanTests(cwd, loadConfig(cwd));
  assert.equal(scan.testFiles, 0);
  assert.deepEqual(scan.skips, []);
});
