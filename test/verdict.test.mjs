import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BRANCH, commitAll, git, harness, hook, project, readJson, scratch, writeJson } from './support.mjs';

const REPORT = '## Criteria\n- A thing exists: PASS\n## Old behavior\nbase: cat a.txt gave no such file\n## New behavior\nhead: cat a.txt gave one\n## Findings\nNone\n';
const BODY = 'Closes ABC-123\n\n## Acceptance criteria\n\n- [x] A thing exists — added one, saw a.txt hold "one"\n\n## Screenshots\n\nNot applicable: no page\n\n## AI review\n\nNo findings.\n';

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

test('CI wants the section when the workflow passes the body', () => {
  const { cwd } = ready();
  const env = { ...process.env, PR_TITLE: 'feat: add a thing', PR_HEAD_REF: BRANCH, PR_BASE_REF: 'development' };
  const check = (body) => harness(cwd, 'check-pr', [], { env: body === undefined ? env : { ...env, PR_BODY: body } });
  assert.equal(check().status, 0);
  assert.match(check('hello').stderr, /no passing "## Independent verification"/);
  assert.equal(check(`## Independent verification\r\n\r\n**PASS** on ${'a'.repeat(40)}, x`).status, 0);
  assert.equal(check(`## Independent verification\n\n**FAIL** on ${'a'.repeat(40)}`).status, 1);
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
