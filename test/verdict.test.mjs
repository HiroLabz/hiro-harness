import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BRANCH, commitAll, git, harness, hook, project, readJson, scratch, writeJson } from './support.mjs';

const REPORT = '## Criteria\n- A thing exists: PASS\n## Old behavior\nbase: cat a.txt gave no such file\n## New behavior\nhead: cat a.txt gave one\n## Findings\nNone\n';
const BODY = 'Closes ABC-123\n\n## Acceptance criteria\n\n- [x] A thing exists — added one, saw a.txt hold "one"\n\n## Screenshots\n\nNot applicable: no page\n\n## Blast radius\n\nNone: one new text file nothing reads\n\n## AI review\n\nNo findings.\n';

function ready() {
  const cwd = project();
  const remote = scratch();
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  writeJson(cwd, 'harness.config.json', { ...readJson(cwd, 'harness.config.json'), review: { independentVerdict: true } });
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, 'feat: add a thing').status, 0);
  publish(cwd);
  const out = scratch();
  const file = (name, text) => { writeFileSync(join(out, name), text); return join(out, name); };
  const pr = (body = BODY) => harness(cwd, 'pr', ['--title', 'feat: add a thing', '--body-file', file('body.md', body), '--dry-run']);
  const record = (result, report = REPORT) => harness(cwd, 'verdict', ['record', '--result', result, '--report', file('report.md', report)]);
  return { cwd, pr, record };
}
function publish(cwd) {
  assert.equal(git(cwd, 'push', '-q', '-u', 'origin', BRANCH).status, 0);
  assert.equal(harness(cwd, 'verify').status, 0);
}

test('pr needs a passing verdict for this exact tree, and prints it', () => {
  const { cwd, pr, record } = ready();
  assert.match(pr().stderr, /No independent verdict/);
  assert.equal(record('FAIL').status, 0);
  assert.match(pr().stderr, /verdict is FAIL/);
  assert.equal(record('PASS+NOTES').status, 0);
  const passed = pr();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /## Independent verification\n\n\*\*PASS\+NOTES\*\* on [0-9a-f]{40}[\s\S]*### Old behavior[\s\S]*## Verification/);
  assert.match(pr(`${BODY}\n## Independent verification\n\n**PASS**\n`).stderr, /Remove your own "## Independent/);

  writeFileSync(join(cwd, 'notes.md'), 'docs');
  commitAll(cwd, 'docs: add notes');
  publish(cwd);
  assert.equal(pr().status, 0, 'docs keep the verdict');
  writeFileSync(join(cwd, 'a.txt'), ' one');
  commitAll(cwd, 'fix: indent the thing');
  publish(cwd);
  assert.match(pr().stderr, /verdict is for another tree/, 'a whitespace change is a code change');
});

// The base branch gains a commit, and the branch merges it.
function mergeFromBase(cwd, files) {
  git(cwd, 'switch', '-q', 'development');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  git(cwd, 'add', '-A');
  assert.equal(git(cwd, 'commit', '-q', '--no-verify', '-m', 'feat: from the base').status, 0);
  git(cwd, 'switch', '-q', BRANCH);
  const merged = git(cwd, 'merge', '-q', '--no-edit', '--no-verify', 'development');
  assert.equal(merged.status, 0, merged.stderr);
}

test('tests, check settings and a merge from the base keep the verdict, here and in CI', () => {
  const { cwd, pr, record } = ready();
  assert.equal(record('PASS').status, 0);
  const verified = head(cwd);
  mkdirSync(join(cwd, 'tests'));
  writeFileSync(join(cwd, 'tests/test_a.py'), 'def test_a():\n    assert 1 + 1 == 2\n');
  commitAll(cwd, 'test: cover the thing');
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { ...config.verify, fullRunTriggers: [] } });
  commitAll(cwd, 'build: change a check setting');
  mergeFromBase(cwd, { 'theirs.txt': 'reviewed in its own pull request' });
  publish(cwd);
  const kept = pr();
  assert.equal(kept.status, 0, kept.stderr);
  const checked = ci(cwd)(section(verified));
  assert.equal(checked.status, 0, checked.stderr);
});

test('a file both the branch and the base changed needs a new verdict, for that file only', () => {
  const { cwd, pr, record } = ready();
  const lines = (first, last) => `${[first, ...'bcdefgh', last].join('\n')}\n`;
  git(cwd, 'switch', '-q', 'development');
  writeFileSync(join(cwd, 'shared.txt'), lines('a', 'i'));
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '--no-verify', '-m', 'feat: shared');
  git(cwd, 'switch', '-q', BRANCH);
  git(cwd, 'merge', '-q', '--no-edit', '--no-verify', 'development');
  writeFileSync(join(cwd, 'shared.txt'), lines('ours', 'i'));
  commitAll(cwd, 'feat: change the shared file');
  assert.equal(record('PASS').status, 0);
  const verified = head(cwd);
  mergeFromBase(cwd, { 'shared.txt': lines('a', 'theirs'), 'theirs.txt': 'x' });
  publish(cwd);
  assert.match(pr().stderr, /changed after it: shared\.txt\. Ask for a check of what changed since/);
  assert.match(ci(cwd)(section(verified)).stderr, /code changed after it: shared\.txt\./);
});

test('undoing part of the change after the verdict needs a new one', () => {
  const { cwd, pr, record } = ready();
  writeFileSync(join(cwd, 'b.txt'), 'b');
  commitAll(cwd, 'feat: add b');
  assert.equal(record('PASS').status, 0);
  const verified = head(cwd);
  rmSync(join(cwd, 'b.txt'));
  commitAll(cwd, 'fix: drop b');
  publish(cwd);
  assert.match(pr().stderr, /changed after it: b\.txt/);
  assert.match(ci(cwd)(section(verified)).stderr, /changed after it: b\.txt/);
});

test('a verdict needs evidence of old and new, every criterion, and a clean tree', () => {
  const { cwd, record } = ready();
  assert.match(record('OK').stderr, /--result is one of/);
  assert.match(record('PASS', REPORT.replace(/## Old[^#]*/, '')).stderr, /"## Old behavior"/);
  assert.match(record('PASS', REPORT.replace(': PASS', ': FAIL')).stderr, /cannot be PASS/);
  assert.match(record('PASS', REPORT.replace(': PASS', '')).stderr, /ending in/);
  writeFileSync(join(cwd, 'b.txt'), 'x');
  assert.match(record('PASS').stderr, /uncommitted/);
});

test('only the verifier subagent records, and it never commits', () => {
  const cwd = project();
  const command = 'node node_modules/hiro-harness/bin/hiro-harness.mjs verdict record --result PASS --report /tmp/r.md';
  const as = (extra, cmd = command) => hook(cwd, 'bash-guard', { tool_input: { command: cmd }, ...extra }).status;
  const verifier = { agent_id: 'a1', agent_type: 'independent-verifier' };
  assert.equal(as({}), 2);
  assert.equal(as({ agent_id: 'a2', agent_type: 'fork' }), 2);
  assert.equal(as({ agent_type: 'independent-verifier' }), 2, 'a session started as the agent is not fresh');
  assert.equal(as({}, `bash -c '${command}'`), 2);
  assert.equal(as(verifier), 0);
  assert.equal(as(verifier, 'git commit -m "fix: x"'), 2);
  assert.equal(as(verifier, 'git worktree add --detach /tmp/base HEAD'), 0);
  assert.equal(as({}, 'npx hiro-harness verdict show'), 0);
});

test('a docs-only branch needs no verdict', () => {
  const cwd = project();
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, review: { independentVerdict: true } });
  commitAll(cwd, 'chore: require the verdict');
  git(cwd, 'branch', '-f', 'development');
  writeFileSync(join(cwd, 'x.md'), 'x');
  commitAll(cwd, 'docs: add x');
  assert.doesNotMatch(harness(cwd, 'verdict', ['show']).stderr, /No independent/);
});

// What CI sees: the pull request's body and head.
function ci(cwd) {
  const env = { ...process.env, PR_TITLE: 'feat: add a thing', PR_HEAD_REF: BRANCH, PR_BASE_REF: 'development', PR_HEAD_SHA: '', GITHUB_EVENT_PATH: '' };
  return (body, extra = {}) => harness(cwd, 'check-pr', [], { env: body === undefined ? { ...env, ...extra } : { ...env, PR_BODY: body, ...extra } });
}
const head = (cwd) => git(cwd, 'rev-parse', 'HEAD').stdout.trim();
const section = (sha, result = 'PASS') => `## Independent verification\n\n**${result}** on ${sha}, compared with x.\n`;

test('CI wants the section when the workflow passes the body', () => {
  const { cwd } = ready();
  const check = ci(cwd);
  assert.equal(check().status, 0);
  assert.match(check('hello').stderr, /no passing "## Independent verification"/);
  assert.equal(check(section(head(cwd)).replaceAll('\n', '\r\n')).status, 0);
  assert.equal(check(section(head(cwd), 'PASS+NOTES')).status, 0);
  assert.equal(check(section(head(cwd), 'FAIL')).status, 1);
});

test('CI does not read a verdict inside an HTML comment', () => {
  const { cwd } = ready();
  const check = ci(cwd);
  assert.match(check(`<!--\n${section(head(cwd))}-->\n`).stderr, /no passing "## Independent/);
  assert.match(check(`<!--\n${section(head(cwd))}`).stderr, /no passing "## Independent/, 'GitHub hides an unclosed comment too');
  assert.equal(check(`<!-- a template note -->\n${section(head(cwd))}`).status, 0);
});

test('CI wants the verdict to name a commit of this pull request with the head\'s code', () => {
  const { cwd } = ready();
  const check = ci(cwd);
  const verified = head(cwd);
  assert.match(check(section('0'.repeat(40))).stderr, /not a commit of this pull request/);
  const base = git(cwd, 'rev-parse', 'development').stdout.trim();
  assert.match(check(section(base)).stderr, /not a commit of this pull request/, 'a commit of the base is not this change');

  writeFileSync(join(cwd, 'notes.md'), 'docs');
  commitAll(cwd, 'docs: add notes');
  assert.equal(check(section(verified)).status, 0, 'docs keep the verdict');
  writeFileSync(join(cwd, 'a.txt'), 'two');
  commitAll(cwd, 'fix: change the thing');
  assert.match(check(section(verified)).stderr, /code changed after it: a\.txt/);
  assert.equal(check(section(head(cwd))).status, 0);
});

test('CI judges the pull request head, not the merge commit it checks out', () => {
  const { cwd } = ready();
  const check = ci(cwd);
  const verified = head(cwd);
  git(cwd, 'switch', '-q', 'development');
  writeFileSync(join(cwd, 'other.txt'), 'x');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '--no-verify', '-m', 'feat: add other');
  git(cwd, 'switch', '-q', '--detach', 'HEAD');
  assert.equal(git(cwd, 'merge', '-q', '--no-ff', '--no-verify', '-m', 'Merge', verified).status, 0);
  const event = join(scratch(), 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { head: { sha: verified } } }));
  assert.equal(check(section(verified), { GITHUB_EVENT_PATH: event }).status, 0);
  assert.equal(check(section(verified), { PR_HEAD_SHA: verified }).status, 0);
});

test('CI takes "only docs" from the branch, not from the body', () => {
  const { cwd } = ready();
  const claim = '## Independent verification\n\nNot applicable: this branch changes only docs.\n';
  assert.match(ci(cwd)(claim).stderr, /changes more than docs: .*a\.txt/);

  git(cwd, 'switch', '-q', '-C', 'development', 'HEAD');
  git(cwd, 'switch', '-q', '-c', 'feature/ABC-124-docs');
  writeFileSync(join(cwd, 'x.md'), 'x');
  commitAll(cwd, 'docs: add x');
  const docs = ci(cwd)(claim, { PR_HEAD_REF: 'feature/ABC-124-docs' });
  assert.equal(docs.status, 0, docs.stderr);
});

test('init writes the engineering skill, its license notices and the verifier agent', () => {
  const cwd = project();
  const at = (path) => join(cwd, '.claude', path);
  assert.match(readFileSync(at('skills/engineering/NOTICE.md'), 'utf8'), /Copyright \(c\) 2026 Lauren Tan[\s\S]*Michael Denyer[\s\S]*2026 Cursor/);
  const skill = readFileSync(at('skills/engineering/SKILL.md'), 'utf8');
  assert.doesNotMatch(skill + readFileSync(at('agents/independent-verifier.md'), 'utf8') + readFileSync(at('skills/engineering/playbooks/opening-a-pr.md'), 'utf8'), /\{\{[A-Z]/);
  // Every file the router names exists.
  for (const [, file] of skill.matchAll(/`((?:methods\/)?[a-z-]+\.md)`/g)) {
    assert.ok(['playbooks', 'methods', ''].some((dir) => existsSync(at(`skills/engineering/${dir}/${file}`))), file);
  }
});
