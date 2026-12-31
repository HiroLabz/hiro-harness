import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { globToRegExp, matchesAny } from '../src/lib/glob.mjs';
import { BRANCH, commitAll, git, harness, hook, project, readJson, scratch, writeJson } from './support.mjs';

// These tests act as a developer's machine: verify never reuses a pass in CI, where they also
// run. A test about CI sets the variable itself.
delete process.env.CI;

// Steps that record that they ran, outside the checkout so the tree stays the one verified.
function recorder(cwd, steps) {
  const log = join(scratch('harness-ran-'), 'ran');
  writeFileSync(log, '');
  writeFileSync(join(cwd, 'record.mjs'), `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');\n`);
  const config = readJson(cwd, 'harness.config.json');
  config.verify.steps = steps;
  writeJson(cwd, 'harness.config.json', config);
  commitAll(cwd, 'chore: record the steps');
  // The base has the same config, so the config itself is not a change on this branch.
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  return () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
}

test('globs: ** spans folders, * stays in one, a bare name matches anywhere, braces alternate', () => {
  assert.ok(globToRegExp('src/**').test('src/a/b.ts'));
  assert.ok(!globToRegExp('src/*.ts').test('src/a/b.ts'));
  assert.ok(globToRegExp('**/*.{ts,tsx}').test('x.tsx'));
  assert.ok(matchesAny('apps/web/package.json', ['package.json']));
  assert.ok(matchesAny('apps/web/.env.local', ['.env*']));
  assert.ok(!matchesAny('src/env.ts', ['.env*']));
});

test('--changed runs only the steps whose paths match, and never the full-tier ones', () => {
  const cwd = project();
  const ran = recorder(cwd, [
    { name: 'web', run: 'node record.mjs web', paths: ['src/**'] },
    { name: 'api', run: 'node record.mjs api', paths: ['api/**'] },
    { name: 'build', run: 'node record.mjs build', tier: 'full' },
    { name: 'legacy-slow', run: 'node record.mjs legacy', fast: false },
  ]);
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.ts'), 'export const a = 1;\n');
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(ran(), ['web']);
  assert.match(result.stdout, /api: skipped \(no changed file matches\)/);
  assert.match(result.stdout, /build: skipped \(full tier\)/);
  assert.match(result.stdout, /verify \(changed\): PASSED/);
});

test('--changed hands a step only its own changed files', () => {
  const cwd = project();
  const ran = recorder(cwd, [{ name: 'lint', run: 'node record.mjs all', changed: 'node record.mjs {files}', paths: ['**/*.ts'] }]);
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.ts'), 'export const a = 1;\n');
  writeFileSync(join(cwd, "src/it's.ts"), 'export const b = 1;\n');
  writeFileSync(join(cwd, 'notes.txt'), 'not ts');
  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0);
  assert.deepEqual(ran(), ["src/a.ts src/it's.ts"]);
});

test('--changed never becomes a full run, unless the project names trigger files', () => {
  const cwd = project();
  const ran = recorder(cwd, [
    { name: 'types', run: 'node record.mjs types' },
    { name: 'web', run: 'node record.mjs web', paths: ['src/**'] },
    { name: 'build', run: 'node record.mjs build', tier: 'full' },
  ]);
  const pkg = readJson(cwd, 'package.json');
  writeJson(cwd, 'package.json', { ...pkg, version: '1.0.1' });
  const scoped = harness(cwd, 'verify', ['--changed']);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.deepEqual(ran(), ['types'], 'a manifest change runs only the steps it matches');
  assert.doesNotMatch(scoped.stdout, /so this is a full run/);

  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { ...config.verify, fullRunTriggers: ['package.json'] } });
  const full = harness(cwd, 'verify', ['--changed']);
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(ran().slice(-3), ['types', 'web', 'build']);
  assert.match(full.stdout, /package\.json changed, so this is a full run/);
});

test('--changed does not run a whole suite because a test file was deleted', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.ts'), 'export const a = 1;\n');
  commitAll(cwd, 'feat: add a');
  git(cwd, 'branch', '-f', 'development');
  const ran = recorder(cwd, [{ name: 'suite', run: 'node record.mjs all', changed: 'node record.mjs {files}', paths: ['src/**'] }]);
  rmSync(join(cwd, 'src/a.ts'));
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(ran(), []);
  assert.match(result.stdout, /suite: skipped \(the changed files that match were deleted; CI runs it in full\)/);
});

test('a docs-only change runs no step', () => {
  const cwd = project();
  const ran = recorder(cwd, [{ name: 'web', run: 'node record.mjs web' }]);
  writeFileSync(join(cwd, 'NOTES.md'), '# notes\n');
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(ran(), []);
  assert.match(result.stdout, /verify \(changed\): PASSED \(docs only\)/);
});

test('with no base branch, --changed checks everything and says so', () => {
  const cwd = project();
  const ran = recorder(cwd, [
    { name: 'web', run: 'node record.mjs web', paths: ['src/**'] },
    { name: 'build', run: 'node record.mjs build', tier: 'full' },
  ]);
  git(cwd, 'branch', '-D', 'development');
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.ts'), '1');
  commitAll(cwd, 'feat: add a');
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no base branch "development"/);
  assert.doesNotMatch(result.stdout, /changed, so this is a full run/, 'committed files are not a change with nothing to compare with');
  assert.deepEqual(ran(), ['web']);
});

test('the Stop hook runs the changed tier, and pr accepts that pass', () => {
  const cwd = project();
  const remote = scratch('harness-remote-');
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  git(cwd, 'push', '-q', 'origin', 'development');
  const session = { session_id: 't1' };
  hook(cwd, 'session-start', session);
  writeFileSync(join(cwd, 'a.txt'), 'one');
  const green = hook(cwd, 'stop', session);
  assert.equal(green.status, 0, green.stderr);
  assert.match(JSON.parse(green.stdout).systemMessage, /verify \(changed\): PASSED/);

  assert.equal(commitAll(cwd, 'feat: add a thing').status, 0);
  assert.equal(git(cwd, 'push', '-q', '-u', 'origin', BRANCH).status, 0);
  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0);
  const body = join(scratch(), 'body.md');
  writeFileSync(body, 'Closes ABC-123\n\n## Acceptance criteria\n\n- [x] A thing exists — added one, saw a.txt hold "one"\n\n## Screenshots\n\nNot applicable: no page\n\n## Blast radius\n\nNone: a new file nothing reads yet\n\n## AI review\n\nNo findings.\n');
  const pr = harness(cwd, 'pr', ['--title', 'feat: add a thing', '--body-file', body, '--dry-run']);
  assert.equal(pr.status, 0, pr.stderr);
  assert.match(pr.stdout, /`pnpm run verify:changed` passed on/);
});

test('a docs edit after a pass keeps the pass', () => {
  const cwd = project();
  const session = { session_id: 't2' };
  hook(cwd, 'session-start', session);
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(hook(cwd, 'stop', session).status, 0);
  writeFileSync(join(cwd, 'README.md'), '# A\n');
  const after = hook(cwd, 'stop', session);
  assert.equal(after.status, 0);
  assert.equal(after.stdout, '', 'nothing to verify again');
});

test('pre-commit runs the staged tier', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.test.ts'), "it.only('a', () => {});\n");
  const refused = commitAll(cwd, 'test: add a');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr + refused.stdout, /src\/a\.test\.ts:1/);

  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { ...config.verify, preCommit: false } });
  assert.equal(commitAll(cwd, 'test: add a').status, 0);
});

test('stopHook.mode off never runs verify', () => {
  const cwd = project();
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, stopHook: { mode: 'off' } });
  writeFileSync(join(cwd, 'state'), 'fail');
  const session = { session_id: 't3' };
  hook(cwd, 'session-start', session);
  assert.equal(hook(cwd, 'stop', session).status, 0);
});

// --- the ratchet, against the base branch -------------------------------------------------

function withTests(cases) {
  const cwd = project();
  mkdirSync(join(cwd, 'src'), { recursive: true });
  writeFileSync(join(cwd, 'src/add.test.ts'), cases.map((name) => `it('${name}', () => {});`).join('\n'));
  commitAll(cwd, 'test: add cases');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  return cwd;
}

test('removing a test fails against the base branch', () => {
  const cwd = withTests(['adds', 'adds again']);
  writeFileSync(join(cwd, 'src/add.test.ts'), "it('adds', () => {});\n");
  for (const args of [[], ['--changed'], ['--check']]) {
    const fell = harness(cwd, 'verify', args);
    assert.equal(fell.status, 1, args.join(' '));
    assert.match(fell.stderr, /testCases: 2 on development, 1 now/);
  }
});

test('adding tests never rewrites the baseline', () => {
  const cwd = withTests(['adds']);
  const before = readFileSync(join(cwd, 'harness.baseline.json'), 'utf8');
  writeFileSync(join(cwd, 'src/more.test.ts'), "it('more', () => {});\n");
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ratchet: PASSED \(2 files, 2 cases; development has 1 files, 1 cases\)/);
  assert.equal(readFileSync(join(cwd, 'harness.baseline.json'), 'utf8'), before);
});

test('a drop a person recorded passes; CI wants it approved on the pull request', () => {
  const cwd = withTests(['adds', 'adds again']);
  writeFileSync(join(cwd, 'src/add.test.ts'), "it('adds', () => {});\n");
  assert.equal(harness(cwd, 'verify', ['--check', '--allow-drop', 'x']).status, 1, 'CI never records a drop');
  const dropped = harness(cwd, 'verify', ['--allow-drop', 'merged two duplicate cases']);
  assert.equal(dropped.status, 0, dropped.stderr);
  const baseline = readJson(cwd, 'harness.baseline.json');
  assert.equal(baseline.drops.at(-1).reason, 'merged two duplicate cases');
  assert.deepEqual(baseline.drops.at(-1).to, { testFiles: 1, testCases: 1 });
  const unapproved = harness(cwd, 'verify', ['--check']);
  assert.equal(unapproved.status, 1);
  assert.match(unapproved.stderr, /baseline: FAILED\n {2}1 new drop\(s\) recorded: merged two duplicate cases/);
  const approved = harness(cwd, 'verify', ['--check'], { env: { ...process.env, HARNESS_BASELINE_APPROVED: 'true' } });
  assert.equal(approved.status, 0, approved.stderr);
  assert.match(approved.stdout, /baseline: PASSED \(approved on the pull request/);
});

test('with no base branch the ratchet says so and passes', () => {
  const cwd = withTests(['adds']);
  git(cwd, 'branch', '-D', 'development');
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ratchet: PASSED \(no base branch to compare with/);
});

// --- reuse: a tree already proven is not run again by the hooks ------------------------------

test('--reuse skips a tree that already passed the same tier against the same base, and nothing else', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'src.ts'), 'export const a = 1;\n');
  const first = harness(cwd, 'verify', ['--changed', '--reuse']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /--- check/, 'nothing recorded yet, so it runs');

  const again = harness(cwd, 'verify', ['--changed', '--reuse']);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /--- check/);
  assert.match(again.stdout, /verify \(changed\): PASSED \(reused: this exact tree passed at .*, against the same base\)/);

  assert.match(harness(cwd, 'verify', ['--changed']).stdout, /--- check/, 'without --reuse, verify always runs');
  assert.match(harness(cwd, 'verify', ['--changed', '--reuse'], { env: { ...process.env, CI: 'true' } }).stdout, /--- check/, 'never in CI');
  assert.match(harness(cwd, 'verify', ['--check', '--reuse']).stdout, /--- check/, 'never with --check');

  // The base moved: the same tree is judged against different changes.
  git(cwd, 'switch', '-q', 'development');
  writeFileSync(join(cwd, 'other.ts'), 'export const o = 1;\n');
  commitAll(cwd, 'chore: move the base');
  git(cwd, 'switch', '-q', BRANCH);
  assert.match(harness(cwd, 'verify', ['--changed', '--reuse']).stdout, /--- check/, 'a new base runs it again');

  writeFileSync(join(cwd, 'src.ts'), 'export const a = 2;\n');
  harness(cwd, 'verify', ['--fast']);
  assert.match(harness(cwd, 'verify', ['--changed', '--reuse']).stdout, /--- check/, 'a fast pass does not stand for a changed one');
});

test('pre-commit with verify.preCommit "changed" runs the changed tier, reusing a pass on the same tree', () => {
  const cwd = project();
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { ...config.verify, preCommit: 'changed' } });
  commitAll(cwd, 'chore: run the changed tier on commit');
  git(cwd, 'branch', '-f', 'development', 'HEAD');

  writeFileSync(join(cwd, 'a.ts'), 'export const a = 1;\n');
  git(cwd, 'add', 'a.ts');
  const ran = git(cwd, 'commit', '-m', 'feat: add a');
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout + ran.stderr, /verify \(changed\): PASSED/);
  assert.match(ran.stdout + ran.stderr, /--- check/);

  writeFileSync(join(cwd, 'b.ts'), 'export const b = 1;\n');
  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0);
  git(cwd, 'add', 'b.ts');
  const reused = git(cwd, 'commit', '-m', 'feat: add b');
  assert.equal(reused.status, 0, reused.stderr);
  assert.match(reused.stdout + reused.stderr, /reused: this exact tree passed/);

  writeFileSync(join(cwd, 'state'), 'fail');
  writeFileSync(join(cwd, 'c.ts'), 'export const c = 1;\n');
  git(cwd, 'add', 'c.ts', 'state');
  const failing = git(cwd, 'commit', '-m', 'feat: add c');
  assert.notEqual(failing.status, 0, 'the whole working tree is checked: the failing state file is in it');
  assert.match(failing.stderr, /pre-commit refused/);

  // A commit of part of the work can only vouch for what it carries: the staged tier, said plainly.
  writeFileSync(join(cwd, 'state'), 'pass\n');
  git(cwd, 'add', 'state');
  writeFileSync(join(cwd, 'd.ts'), 'export const d = 1;\n');
  const partial = git(cwd, 'commit', '-m', 'feat: add c');
  assert.equal(partial.status, 0, partial.stderr);
  assert.match(partial.stdout + partial.stderr, /checked only what this commit carries \(the staged tier\): d\.ts is not part of it/);
});

test('pre-push with verify.prePush runs the changed tier on what is pushed', () => {
  const cwd = project();
  const remote = mkdtempSync(join(tmpdir(), 'harness-remote-'));
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { ...config.verify, prePush: true } });
  commitAll(cwd, 'chore: verify on push');

  const pushed = git(cwd, 'push', '-q', 'origin', `HEAD:${BRANCH}`);
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, /verify \(changed\): PASSED/);

  writeFileSync(join(cwd, 'next.ts'), 'export const n = 1;\n');
  commitAll(cwd, 'feat: add next');
  writeFileSync(join(cwd, 'wip.ts'), 'export const w = 1;\n');
  const dirty = git(cwd, 'push', '-q', 'origin', `HEAD:${BRANCH}`);
  assert.notEqual(dirty.status, 0);
  assert.match(dirty.stderr, /pre-push verifies what you push, and the working tree holds more: wip\.ts\. Commit it, or stash it \(git stash -u\), push, then git stash pop/);
});

test('pre-push with verify.prePush refuses a commit that is not the one checked out', () => {
  const cwd = project();
  const remote = mkdtempSync(join(tmpdir(), 'harness-remote-'));
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { ...config.verify, prePush: true } });
  commitAll(cwd, 'chore: verify on push');
  const published = git(cwd, 'rev-parse', 'HEAD').stdout.trim();

  const FAILING = 'feature/ABC-124-break-it';
  git(cwd, 'switch', '-q', '-c', FAILING);
  writeFileSync(join(cwd, 'state'), 'fail');
  git(cwd, 'add', 'state');
  assert.equal(git(cwd, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'feat: break it').status, 0);
  const failing = git(cwd, 'rev-parse', 'HEAD').stdout.trim();
  git(cwd, 'switch', '-q', BRANCH);

  const refused = git(cwd, 'push', '-q', 'origin', FAILING);
  assert.notEqual(refused.status, 0, refused.stdout + refused.stderr);
  assert.ok(refused.stderr.includes(`pre-push verifies the commit that is checked out, and ${FAILING} is at ${failing.slice(0, 9)}, which is not it. Switch to that commit, then push it on its own.`), refused.stderr);
  assert.notEqual(git(cwd, 'push', '-q', 'origin', BRANCH, FAILING).status, 0, 'one of two is enough');
  assert.notEqual(git(cwd, 'push', '-q', 'origin', `${failing}:refs/tags/v9`).status, 0, 'a tag that carries new commits too');
  assert.equal(git(remote, 'for-each-ref').stdout, '', 'nothing reached the remote');

  // What is checked out still goes, by any name, and so does an annotated tag on it, a
  // deletion, and later a tag on a commit the remote has.
  git(cwd, '-c', 'tag.gpgsign=false', 'tag', '-a', 'v1', '-m', 'one');
  const pushed = git(cwd, 'push', '-q', 'origin', BRANCH, 'v1');
  assert.equal(pushed.status, 0, pushed.stderr);
  writeFileSync(join(cwd, 'next.ts'), 'export const n = 1;\n');
  commitAll(cwd, 'feat: add next');
  const tag = git(cwd, 'push', '-q', 'origin', `${published}:refs/tags/v0`);
  assert.equal(tag.status, 0, tag.stderr);
  const deleted = git(cwd, 'push', '-q', 'origin', ':refs/tags/v0');
  assert.equal(deleted.status, 0, deleted.stderr);
});
