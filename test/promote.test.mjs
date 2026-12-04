// Promotion: a pull request between two protected branches, opened with the CI result as
// its proof.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ghStub, git, harness, project, read, readJson, run, scratch } from './support.mjs';

const GREEN = [{ name: 'gate', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }];

// A gh that answers by subcommand: the checks, the open pull requests, and a created one.
function stub({ checks = GREEN, open = [], fails = '' } = {}) {
  const gh = ghStub();
  const put = (name, value) => writeFileSync(join(gh.dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  put('api', { check_runs: checks });
  put('list', open);
  put('create', 'https://github.com/x/y/pull/9\n');
  writeFileSync(
    join(gh.dir, 'gh'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${gh.dir}/calls"\nfor arg in "$@"; do case "$arg" in *.md) cp "$arg" "${gh.dir}/last-body.md";; esac; done\n` +
      `case "$1 $2" in "${fails}"*) [ -n "${fails}" ] && { echo "not signed in" >&2; exit 1; };; esac\n` +
      `case "$1" in api) cat "${gh.dir}/api";; pr) cat "${gh.dir}/$2";; esac\n`,
  );
  return gh;
}

function commit(cwd, file, message) {
  writeFileSync(join(cwd, file), message);
  git(cwd, 'add', file);
  assert.equal(git(cwd, 'commit', '-q', '--no-verify', '-m', message).status, 0);
}

// development is one change ahead of main, and both are on the remote.
function ready() {
  const cwd = project();
  const remote = scratch();
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  git(cwd, 'switch', '-q', 'development');
  commit(cwd, 'a.txt', 'feat: add a thing');
  const push = () => assert.equal(git(cwd, 'push', '-q', '--no-verify', 'origin', 'main', 'development').status, 0);
  push();
  const promote = (args, gh = stub()) => harness(cwd, 'promote', args, { env: gh.env });
  return { cwd, push, promote };
}
const TO_MAIN = ['--from', 'development', '--to', 'main'];

test('promote opens a pull request between protected branches, and never merges', () => {
  const { cwd, promote } = ready();
  const gh = stub();
  const opened = promote(TO_MAIN, gh);
  assert.equal(opened.status, 0, opened.stderr);
  assert.match(gh.calls(), /^pr create --base main --head development --title chore: promote development to main --body-file/m);
  assert.doesNotMatch(gh.calls(), /merge/);
  const body = read(gh.dir, 'last-body.md');
  assert.match(body, /feat: add a thing/);
  assert.match(body, new RegExp(git(cwd, 'rev-parse', 'development').stdout.trim()));
  assert.match(body, /merge commit/i);
});

test('a dry run prints the pull request and opens nothing', () => {
  const { promote } = ready();
  const gh = stub();
  const dry = promote([...TO_MAIN, '--dry-run'], gh);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /chore: promote development to main[\s\S]*feat: add a thing/);
  assert.doesNotMatch(gh.calls(), /pr create/);
});

test('promote refuses the wrong branches', () => {
  const { promote } = ready();
  const refused = (args, pattern) => {
    const gh = stub();
    const result = promote(args, gh);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(gh.calls(), /pr create/);
  };
  refused([], /--from <branch> --to <branch>/);
  refused(['--from', 'feature/ABC-123-add-thing', '--to', 'main'], /not a protected branch/);
  refused(['--from', 'main', '--to', 'development'], /wrong direction/);
  refused(['--from', 'main', '--to', 'main'], /wrong direction/);
  refused(['--from', 'development', '--to', 'staging'], /origin has no branch "staging"/);
});

test('promote refuses when there is nothing to promote, and after it was promoted', () => {
  const { cwd, push, promote } = ready();
  git(cwd, 'switch', '-q', 'main');
  assert.equal(git(cwd, 'merge', '-q', '--no-ff', '--no-verify', '-m', 'Merge pull request #2', 'development').status, 0);
  push();
  assert.match(promote(TO_MAIN).stderr, /nothing to promote/i);

  // The merge commit of the last promotion is only on main. That is not a divergence.
  git(cwd, 'switch', '-q', 'development');
  commit(cwd, 'b.txt', 'feat: add another');
  push();
  const again = promote(TO_MAIN);
  assert.equal(again.status, 0, again.stderr);
});

test('promote refuses a target with commits the source lacks', () => {
  const { cwd, push, promote } = ready();
  git(cwd, 'switch', '-q', 'main');
  commit(cwd, 'hot.txt', 'fix: hotfix on main');
  push();
  const refused = promote(TO_MAIN);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /main has commits development lacks[\s\S]*fix: hotfix on main/);
});

test('promote needs a green gate on the head of the source', () => {
  const { promote } = ready();
  const gate = (over) => [{ ...GREEN[0], ...over }];
  for (const [checks, pattern] of [
    [[], /no "gate" check/],
    [gate({ status: 'in_progress', conclusion: null }), /"gate" is in_progress/],
    [gate({ conclusion: 'failure' }), /"gate" is failure/],
    [gate({ app: { slug: 'someone-else' } }), /no "gate" check/],
    [[...gate({ conclusion: 'failure' }), ...GREEN], /"gate" is failure/],
  ]) {
    const gh = stub({ checks });
    const result = promote(TO_MAIN, gh);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(gh.calls(), /pr create/);
  }
  assert.match(promote(TO_MAIN, stub({ fails: 'api' })).stderr, /not signed in/);
});

test('promote does not open a second pull request', () => {
  const { promote } = ready();
  const refused = promote(TO_MAIN, stub({ open: [{ url: 'https://github.com/x/y/pull/2' }] }));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already open: https:\/\/github\.com\/x\/y\/pull\/2/);
});

test('promote reads what is on the remote, not stale local refs', () => {
  const { cwd, promote } = ready();
  const other = scratch();
  const remote = git(cwd, 'remote', 'get-url', 'origin').stdout.trim();
  assert.equal(run(other, 'git', ['clone', '-q', '-b', 'development', remote, '.']).status, 0);
  git(other, 'config', 'user.name', 'Test');
  git(other, 'config', 'user.email', 'test@example.com');
  commit(other, 'c.txt', 'feat: pushed by someone else');
  assert.equal(git(other, 'push', '-q', 'origin', 'development').status, 0);
  assert.match(promote([...TO_MAIN, '--dry-run']).stdout, /feat: pushed by someone else/);
});

test('init adds the promote script', () => {
  assert.equal(readJson(project(), 'package.json').scripts.promote, 'hiro-harness promote');
});
