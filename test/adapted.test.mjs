// The checks in every language, not only JavaScript, and work done by several agents at once.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { baselineLoosened } from '../src/lib/baseline.mjs';
import { analyse } from '../src/lib/blast.mjs';
import { markerProblems } from '../src/lib/comments.mjs';
import { DEFAULTS } from '../src/lib/config.mjs';
import { failedTests, failureBlock, testsRun } from '../src/lib/failures.mjs';
import { suppressions } from '../src/lib/figures.mjs';
import { retryProblems } from '../src/lib/retries.mjs';
import { maxLinesCheck } from '../src/lib/size.mjs';
import { codeLines, isSource } from '../src/lib/source.mjs';
import { commitAll, git, harness, hook, project, read, readJson, scratch, writeJson } from './support.mjs';

const config = structuredClone(DEFAULTS);

// --- every language --------------------------------------------------------------------------

test('source files are found in every language, without generated or installed ones', () => {
  for (const path of ['a.ts', 'api/main.py', 'lib/home.dart', 'app/User.php', 'app.config.js']) assert.ok(isSource(path), path);
  for (const path of ['next-env.d.ts', 'lib/user.g.dart', 'lib/user.freezed.dart', 'api/user_pb2.py', 'vendor/x/A.php', '.venv/lib/a.py', 'README.md']) assert.ok(!isSource(path), path);
});

test('lines of code are counted by each language\'s comments', () => {
  assert.equal(codeLines('# a note\nx = 1\n\ny = 2  # why\n', 'a.py'), 2);
  assert.equal(codeLines('<?php\n# a note\n// another\n/* a\n b */\n#[Test]\nfunction a() {}\n', 'A.php'), 3);
  assert.equal(codeLines('/// Doc.\n// note\nvoid main() {}\n', 'a.dart'), 1);
  assert.equal(codeLines('# not a comment here\n', 'a.ts'), 1);
  const files = { 'a.py': 'x = 1\n'.repeat(5), 'b.g.dart': 'int x = 1;\n'.repeat(9) };
  const { problems } = maxLinesCheck(Object.keys(files), (file) => files[file], { limit: 3, ignore: [] }, {});
  assert.deepEqual(problems.map((problem) => problem.file), ['a.py']);
});

test('markers and suppressions are read in every language', () => {
  const files = {
    'a.py': 'x = 1  # TODO later\ny = f()  # noqa: E501\ns = "TODO in a string"\nz = g()  # type: ignore\n',
    'a.dart': '// FIXME: soon\n// ignore: avoid_print\nprint(1);\n',
    'A.php': '<?php\n# HACK\n/** @phpstan-ignore-next-line */\n',
    'a.ts': '/* XXX */\n// @ts-expect-error old types\n',
    'a.g.dart': '// TODO generated\n// ignore: type\n',
  };
  const read = (file) => files[file];
  assert.deepEqual(markerProblems(Object.keys(files), read).map(({ file, line, marker }) => `${file}:${line} ${marker}`), ['a.py:1 TODO', 'a.dart:1 FIXME', 'A.php:2 HACK', 'a.ts:1 XXX']);
  const { figures } = suppressions(Object.keys(files), read, { ignore: [] });
  assert.equal(figures.suppressions, 5);
});

test('retries are refused in Python, Dart and jest, and test data is left alone', () => {
  const files = {
    'tests/test_a.py': '@pytest.mark.flaky(reruns=2)\ndef test_a():\n    row = make(retries=3)\n',
    'pyproject.toml': '[tool.pytest.ini_options]\naddopts = "-q --reruns 2"\n',
    'test/a_test.dart': "@Retry(3)\nvoid main() {\n  test('a', () {}, retry: 2);\n}\n",
    'dart_test.yaml': '# retry: 9\nretry: 3\n',
    'src/a.test.ts': "jest.retryTimes(2);\nconst row = make({ retries: 3 });\n",
    'pytest.ini': '[pytest]\naddopts = -q\n',
  };
  const found = retryProblems(Object.keys(files), (file) => files[file], config, ['uv run pytest --reruns 1', 'curl --retry 3 x']);
  assert.deepEqual(found.map((line) => line.trim().split('  ')[0]), [
    'tests/test_a.py:1', 'pyproject.toml:2', 'test/a_test.dart:1', 'test/a_test.dart:3', 'dart_test.yaml:2', 'src/a.test.ts:1', 'harness.config.json: uv run pytest --reruns 1',
  ]);
});

const RUNS = [
  ['vitest', ' Test Files  1 passed (1)\n      Tests  2 failed | 10 passed (12)\n', 12],
  ['jest', 'Tests:       1 skipped, 1 failed, 2 passed, 4 total\n', 3],
  ['node:test spec', 'ℹ tests 5\nℹ suites 0\nℹ pass 4\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\n', 4],
  ['node:test tap', '# tests 5\n# suites 0\n# pass 5\n# fail 0\n# cancelled 0\n# skipped 0\n', 5],
  ['Playwright', '  1 failed\n    [chromium] › a.spec.ts:1:1 › a\n  3 passed (20s)\n', 4],
  ['pytest', '========= 1 failed, 2 passed, 1 skipped in 0.12s =========\n', 3],
  ['pytest -q', '3 passed in 0.01s\n', 3],
  ['pytest, all skipped', '==== 2 skipped in 0.01s ====\n', 0],
  ['pytest, none', '==== no tests ran in 0.01s ====\n', 0],
  ['dart test', '00:00 +0: loading test/a_test.dart\n00:01 +3 ~1 -1: Some tests failed.\n', 4],
  ['flutter test', '00:02 +7: All tests passed!\n', 7],
  ['dart test on GitHub', '✅ test/a_test.dart: a\n🎉 3 tests passed.\n', 3],
  ['PHPUnit', 'OK (3 tests, 5 assertions)\n', 3],
  ['PHPUnit, a failure', 'FAILURES!\nTests: 3, Assertions: 5, Failures: 1, Skipped: 1.\n', 2],
  ['PHPUnit, none', 'No tests executed!\n', 0],
  ['Pest', '  Tests:    1 failed, 2 passed (3 assertions)\n  Duration: 0.10s\n', 3],
  ['two packages', 'Tests:       2 passed, 2 total\nTests:       3 passed, 3 total\n', 5],
  ['one package with none', 'No tests found, exiting with code 0\nTests:       2 passed, 2 total\n', 2],
  ['something else', 'built in 3s\n', null],
];
for (const [name, output, count] of RUNS) test(`the number of tests is read from ${name}`, () => assert.equal(testsRun(output), count));

test('the failing tests are named for each runner', () => {
  assert.deepEqual(failedTests('FAILED tests/test_a.py::test_b - assert 1 == 2\n1 failed in 0.1s\n'), ['tests/test_a.py::test_b']);
  assert.deepEqual(failedTests('00:01 +0 -1: test/a_test.dart: adds numbers [E]\n00:01 +0 -1: Some tests failed.\n'), ['test/a_test.dart: adds numbers']);
  assert.deepEqual(failedTests('1) Tests\\ATest::testB\nFailed asserting\n'), ['Tests\\ATest::testB']);
  assert.deepEqual(failedTests('   FAILED  Tests\\Unit\\ATest > it adds\n'), ['Tests\\Unit\\ATest > it adds']);
  assert.deepEqual(failedTests('  ● Console\n\n  ● sums › adds\n\nTests:       1 failed, 1 total\n'), ['sums › adds']);
  assert.deepEqual(failedTests('✖ adds (1.2ms)\nℹ tests 1\n'), ['adds']);
  assert.deepEqual(failedTests('✖ 3 problems (1 error, 2 warnings)\n'), [], 'a lint tool is not a test run');
  assert.match(failureBlock('FAILED tests/test_a.py::test_b - x\n==== 1 failed in 0.1s ====\n'), /1 failing test:\n {4}tests\/test_a\.py::test_b/);
});

test('blast-radius maps Python, Dart and PHP', () => {
  const cwd = scratch();
  git(cwd, 'init', '-q');
  const diff = (file, removed, added = []) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${removed.map((line) => `-${line}`).join('\n')}\n${added.map((line) => `+${line}`).join('\n')}\n`;
  const files = ['api/a.py', 'lib/a.dart', 'app/A.php', 'routes/web.php'];
  const result = analyse({
    root: cwd,
    files,
    diff: [
      diff('api/a.py', ['def total(rows):', '    def inner():', '@router.get("/totals/{id}")'], ['key = os.environ["PAY_KEY"]']),
      diff('lib/a.dart', ['class Cart {', '  void add() {', 'Future<int> load(String id) async {', '  return compute(1);'], ["const url = String.fromEnvironment('API_URL');"]),
      diff('app/A.php', ['final class Invoice', '    public function index()'], ["$x = env('MAIL_HOST');"]),
      diff('routes/web.php', ["Route::get('users/{user}', [UserController::class, 'show']);"]),
    ].join(''),
  });
  assert.deepEqual(result.exports.map((item) => item.name), ['total', 'Cart', 'load', 'Invoice']);
  assert.deepEqual(result.routes.map((item) => `${item.method} ${item.path}`), ['get /totals/{id}', 'get /users/{user}']);
  assert.deepEqual(result.env.map((item) => item.name).sort(), ['API_URL', 'MAIL_HOST', 'PAY_KEY']);
});

// --- the baseline ----------------------------------------------------------------------------

test('a new accessibility or route exemption loosens the baseline, like a screenshot one', () => {
  const before = { screenshotExempt: ['a'], axeExempt: ['a'], routesExempt: ['/a'] };
  assert.deepEqual(baselineLoosened(before, { screenshotExempt: [], axeExempt: ['a'], routesExempt: [] }), []);
  assert.deepEqual(baselineLoosened(before, { screenshotExempt: ['a', 'b'], axeExempt: ['a', 'c'], routesExempt: ['/a', '/d'] }), [
    'new screenshot exemptions: b', 'new accessibility exemptions: c', 'new route exemptions: /d',
  ]);
});

test('CI lets the pull request that installs the harness write the first exemptions, and no later one', () => {
  const cwd = project();
  const list = (specs) => writeJson(cwd, 'harness.baseline.json', { ...readJson(cwd, 'harness.baseline.json'), screenshotExempt: specs });
  const spec = (name) => {
    mkdirSync(join(cwd, 'e2e'), { recursive: true });
    writeFileSync(join(cwd, 'e2e', name), "test('x', () => {});\n");
  };
  spec('old.spec.ts');
  list(['e2e/old.spec.ts']);
  const env = { ...process.env, HARNESS_BASELINE_APPROVED: '' };
  // The base branch as it was before the harness.
  git(cwd, 'checkout', '-q', '--orphan', 'before');
  git(cwd, 'rm', '-q', '-r', '-f', '--cached', '.');
  git(cwd, 'add', 'package.json', '.gitignore');
  git(cwd, 'commit', '-q', '--no-verify', '-m', 'before');
  git(cwd, 'branch', '-f', 'development', 'before');
  git(cwd, 'checkout', '-q', '-b', 'feature/ABC-1-install-harness');
  const install = harness(cwd, 'verify', ['--check'], { env });
  assert.match(install.stdout, /baseline: PASSED/, install.stdout + install.stderr);

  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '--no-verify', '-m', 'install');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  spec('new.spec.ts');
  list(['e2e/new.spec.ts', 'e2e/old.spec.ts']);
  const later = harness(cwd, 'verify', ['--check'], { env });
  assert.equal(later.status, 1);
  assert.match(later.stderr, /baseline: FAILED\n {2}new screenshot exemptions: e2e\/new\.spec\.ts/);
});

test('the verdict file cannot be written from the shell', () => {
  const cwd = project();
  const refused = hook(cwd, 'bash-guard', { tool_input: { command: 'echo \'{"result":"PASS"}\' > .git/harness/verdict.json' } });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /Do not write the verdict by hand/);
  assert.equal(hook(cwd, 'bash-guard', { tool_input: { command: 'cat .git/harness/verdict.json' } }).status, 0);
});

// --- several agents at once --------------------------------------------------------------------

// A project whose base is committed, and a linked worktree an agent works in. The worktree
// has no node_modules, as a new one never does; the hook runs from the session's checkout.
function withWorktree() {
  const cwd = project();
  commitAll(cwd, 'chore: adopt the harness');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  const tree = join(scratch('harness-tree-'), 'wt');
  const made = git(cwd, 'worktree', 'add', '-q', '-b', 'feature/ABC-2-agent', tree, 'HEAD');
  assert.equal(made.status, 0, made.stderr);
  hook(cwd, 'session-start', { session_id: 's1' });
  const stop = (extra = {}) => hook(cwd, 'subagent-stop', { cwd: tree, session_id: 's1', agent_id: 'a1', agent_type: 'general-purpose', ...extra });
  return { cwd, tree: git(tree, 'rev-parse', '--show-toplevel').stdout.trim(), stop };
}

test('an agent that changed its own worktree is held to verify there, uncommitted or committed', () => {
  const { tree, stop } = withWorktree();
  const untouched = stop();
  assert.equal(untouched.status, 0);
  assert.equal(untouched.stdout, '', 'an agent that changed nothing runs nothing');

  writeFileSync(join(tree, 'state'), 'fail');
  const failed = stop();
  assert.equal(failed.status, 2, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /verify: FAILED \(attempt 1\/2\)/);
  assert.match(failed.stderr, /install the dependencies in .* first: it has no node_modules/);

  // Committing the work does not hide it.
  git(tree, 'add', 'state');
  git(tree, 'commit', '-q', '--no-verify', '-m', 'feat: x');
  assert.equal(git(tree, 'status', '--porcelain').stdout, '');
  assert.match(stop().stderr, /attempt 2\/2/);
  assert.equal(stop().status, 0, 'and never blocks a third time');
  assert.match(stop({ agent_id: 'a2' }).stderr, /attempt 1\/2/, 'each agent has its own budget');

  writeFileSync(join(tree, 'state'), 'ok');
  const passed = stop();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /PASSED/);
  assert.equal(stop().stdout, '', 'the same tree is not verified twice');
});

test('agents sharing the session\'s checkout are left to its own Stop hook, and readers are left alone', () => {
  const { cwd, tree, stop } = withWorktree();
  writeFileSync(join(cwd, 'state'), 'fail');
  assert.equal(stop({ cwd }).status, 0);
  assert.equal(hook(cwd, 'stop', { session_id: 's1' }).status, 2, 'the session answers for the shared checkout');
  writeFileSync(join(tree, 'state'), 'fail');
  for (const agent_type of ['Explore', 'Plan', 'independent-verifier']) assert.equal(stop({ agent_type }).status, 0, agent_type);
  assert.equal(stop().status, 2);
});

test('two agents verify in their own worktrees at the same time', () => {
  const { cwd, tree } = withWorktree();
  // A verify running in the session's checkout holds that checkout's lock, not the worktree's.
  const lock = join(cwd, '.git/harness/verify.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'pid'), String(process.pid));
  assert.notEqual(harness(cwd, 'verify').status, 0, 'one verify per checkout');
  writeFileSync(join(tree, 'state'), 'ok');
  const done = hook(cwd, 'subagent-stop', { cwd: tree, session_id: 's1', agent_id: 'a1' });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /PASSED/);
});

test('the edit guard holds in another worktree reached by its absolute path', () => {
  const { cwd, tree } = withWorktree();
  const edit = (file_path, extra = {}) => hook(cwd, 'edit-guard', { cwd, tool_input: { file_path, ...extra } });
  assert.equal(edit(join(tree, 'harness.baseline.json')).status, 2);
  assert.equal(edit(join(tree, 'src/new/a.test.ts'), { content: "it.skip('x', () => {});" }).status, 2);
  assert.equal(edit(join(tree, 'src/new/a.ts'), { content: 'export {};' }).status, 0);
});

test('init wires the subagent hook once, and a rerun keeps one', () => {
  const cwd = project();
  harness(cwd, 'init');
  const { hooks } = readJson(cwd, '.claude/settings.json');
  assert.equal(hooks.SubagentStop.length, 1);
  assert.match(hooks.SubagentStop[0].hooks[0].command, /harness-hook\.mjs" subagent-stop$/);
  assert.match(read(cwd, 'CLAUDE.md'), /`subagent-stop`/);
  // One `types:` per trigger: a second is invalid YAML, and GitHub would run nothing.
  const workflow = readFileSync(join(cwd, '.github/workflows/verify.yml'), 'utf8');
  assert.equal(workflow.match(/^ {4}types:/gm).length, 1);
  assert.match(workflow, /types: \[.*edited, labeled, unlabeled\]/);
  assert.ok(existsSync(join(cwd, '.claude/skills/engineering/methods/correct.md')));
});

// Found by running two real agents: Claude Code puts their worktrees inside the checkout, on
// branches named worktree-agent-<id>, with no node_modules.
function agentWorktree(cwd, id) {
  const tree = join(cwd, '.claude/worktrees', `agent-${id}`);
  assert.equal(git(cwd, 'worktree', 'add', '-q', '-b', `worktree-agent-${id}`, tree, 'HEAD').status, 0);
  return tree;
}

test('an agent worktree inside the checkout is no part of it', () => {
  const cwd = project();
  commitAll(cwd, 'chore: adopt the harness');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  // A checkout nested somewhere git does list it.
  assert.equal(git(cwd, 'worktree', 'add', '-q', '-b', 'worktree-elsewhere', join(cwd, 'nested/wt'), 'HEAD').status, 0);
  const tree = agentWorktree(cwd, 'a1');
  writeFileSync(join(tree, 'b.test.ts'), "it.only('x', () => {}); // TODO\n");
  for (const args of [['--changed'], [], ['--changed', '--base', 'no-such-ref']]) {
    const result = harness(cwd, 'verify', args);
    assert.doesNotMatch(result.stderr, /EISDIR/, args.join(' '));
  }
  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0);
  assert.doesNotMatch(git(cwd, 'status', '--porcelain').stdout, /\.claude\/worktrees/);
  harness(cwd, 'verify');
  const exclude = readFileSync(join(cwd, '.git/info/exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((line) => line === '/.claude/worktrees/').length, 1);
});

test('an agent commits on its worktree branch with the task id, is checked, and cannot push it', () => {
  const cwd = project();
  commitAll(cwd, 'chore: adopt the harness');
  const tree = agentWorktree(cwd, 'a1');
  writeFileSync(join(tree, 'a.test.ts'), "it.only('x', () => {});\n");
  const refused = commitAll(tree, 'feat: add a test');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /skipped tests: FAILED/, 'the staged tier runs without an install there');
  writeFileSync(join(tree, 'a.test.ts'), "it('x', () => {});\n");
  const done = commitAll(tree, 'feat: add a test');
  assert.equal(done.status, 0, done.stderr);
  assert.match(git(tree, 'log', '-1', '--format=%B').stdout, /^Refs: ABC-123$/m);

  const remote = scratch();
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  const push = git(tree, 'push', 'origin', 'worktree-agent-a1');
  assert.notEqual(push.status, 0);
  assert.match(push.stderr, /does not follow the pattern/);

  // With no task to take the id from, the message has to name it.
  git(cwd, 'switch', '-q', 'development');
  writeFileSync(join(tree, 'c.txt'), 'c');
  assert.match(commitAll(tree, 'feat: add c').stderr, /End the message with a line naming it/);
  assert.equal(commitAll(tree, 'feat: add c\n\nRefs: ABC-123').status, 0);
});

test('init starts agent worktrees from HEAD, unless the project chose otherwise', () => {
  const cwd = project();
  assert.equal(readJson(cwd, '.claude/settings.json').worktree.baseRef, 'head');
  writeJson(cwd, '.claude/settings.json', { ...readJson(cwd, '.claude/settings.json'), worktree: { baseRef: 'fresh', other: 1 } });
  harness(cwd, 'init');
  assert.deepEqual(readJson(cwd, '.claude/settings.json').worktree, { baseRef: 'fresh', other: 1 });
});

test('audit scans every lockfile at the root', () => {
  const cwd = project();
  for (const file of ['package-lock.json', 'uv.lock']) writeFileSync(join(cwd, file), '');
  const bin = scratch();
  writeFileSync(join(bin, 'osv-scanner'), `#!/bin/sh\nprintf '%s ' "$@" > "${bin}/args"\necho '{}'\n`, { mode: 0o755 });
  const result = harness(cwd, 'audit', [], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(bin, 'args'), 'utf8'), /--lockfile package-lock\.json --lockfile uv\.lock/);
});
