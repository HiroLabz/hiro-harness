// What a trial on a real project turned up: each test is one finding, kept fixed.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lowestMajor, missingBranches, nodeVersionSetting, repeatedWork, titleTypes, withBranches } from '../src/lib/ci.mjs';
import { DEFAULTS } from '../src/lib/config.mjs';
import { sameFolder } from '../src/lib/git.mjs';
import { matchesAny } from '../src/lib/glob.mjs';
import { needsPosixShell } from '../src/lib/preflight.mjs';
import { branchProblem, headerProblems, issueIdFromBranch } from '../src/lib/rules.mjs';
import { commitAll, git, harness, hook, project, read, readJson, scratch, writeJson } from './support.mjs';

const REPORT = '## Criteria\n- A thing exists: PASS\n## Old behavior\nbase: cat a.txt gave no such file\n## New behavior\nhead: cat a.txt gave one\n## Findings\nNone\n';
const workflow = (dir, name, text) => {
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  writeFileSync(join(dir, '.github/workflows', name), text);
};
const configure = (cwd, change) => writeJson(cwd, 'harness.config.json', { ...readJson(cwd, 'harness.config.json'), ...change });

test('the repository root is recognised whatever case Windows gives the drive letter', () => {
  const windows = { platform: 'win32', real: (path) => path };
  assert.ok(sameFolder('c:\\Users\\dev\\app', 'C:/Users/dev/app', windows));
  assert.ok(sameFolder('C:/Users/dev/app/', 'C:/Users/dev/app', windows));
  assert.ok(!sameFolder('C:/Users/dev/app/web', 'C:/Users/dev/app', windows));
  assert.ok(!sameFolder('/srv/App', '/srv/app', { platform: 'linux', real: (path) => path }));
  const dir = scratch();
  symlinkSync(dir, `${dir}-link`);
  assert.ok(sameFolder(`${dir}-link`, dir));
});

test('an untracked link to a folder does not stop verify', () => {
  const cwd = project();
  symlinkSync(mkdtempSync(join(tmpdir(), 'elsewhere-')), join(cwd, 'shared'));
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 0, result.stderr);
});

test('verdict section prints what CI reads, for a tool that opens the pull request itself', () => {
  const cwd = project();
  configure(cwd, { review: { independentVerdict: true } });
  writeFileSync(join(cwd, 'a.txt'), 'one');
  commitAll(cwd, 'feat: add a thing');
  const none = harness(cwd, 'verdict', ['section']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No independent verdict/);
  const file = join(scratch(), 'report.md');
  writeFileSync(file, REPORT);
  const record = (result) => harness(cwd, 'verdict', ['record', '--result', result, '--report', file]);
  assert.equal(record('FAIL').status, 0);
  assert.equal(harness(cwd, 'verdict', ['section']).status, 1);
  assert.equal(record('PASS').status, 0);
  const section = harness(cwd, 'verdict', ['section']);
  assert.equal(section.status, 0, section.stderr);
  const check = (body) => harness(cwd, 'check-pr', [], { env: { ...process.env, GITHUB_EVENT_PATH: '', PR_TITLE: 'feat: add a thing', PR_HEAD_REF: 'bugfix/ABC-123-add-thing', PR_BASE_REF: 'development', PR_HEAD_SHA: git(cwd, 'rev-parse', 'HEAD').stdout.trim(), PR_BODY: body } });
  assert.equal(check(section.stdout).status, 0, check(section.stdout).stderr);
  assert.match(check('no proof').stderr, /no passing "## Independent verification"/);
  // The code moved on after the verdict: CI refuses the old one.
  writeFileSync(join(cwd, 'a.txt'), 'two');
  commitAll(cwd, 'fix: change the thing');
  assert.match(check(section.stdout).stderr, /the code changed after it: a\.txt/);
});

test('a task id is optional with issueRequired false, and still read when it is there', () => {
  const free = { ...DEFAULTS, issueRequired: false };
  assert.equal(branchProblem('feature/add-login-form', free), null);
  assert.equal(issueIdFromBranch('feature/add-login-form', free), null);
  assert.equal(issueIdFromBranch('fix/ABC-12-add-login-form', free), 'ABC-12');
  assert.match(branchProblem('login', free), /<type>\/<short-slug>/);
  assert.match(branchProblem('feature/add-login-form', DEFAULTS), /<ISSUE-ID>/);

  const cwd = project();
  configure(cwd, { issueRequired: false });
  git(cwd, 'switch', '-q', '-c', 'feature/no-task');
  writeFileSync(join(cwd, 'a.txt'), 'one');
  const made = commitAll(cwd, 'feat: add a thing');
  assert.equal(made.status, 0, made.stderr);
  assert.doesNotMatch(git(cwd, 'log', '-1', '--format=%B').stdout, /Refs:/);
});

test('bugfix/ is accepted beside fix/, and a placeholder ClickUp id is not', () => {
  assert.equal(branchProblem('bugfix/CU-86abc123-stop-the-crash', DEFAULTS), null);
  assert.match(branchProblem('bugfix/CU-86abc123-x', { ...DEFAULTS, branches: { ...DEFAULTS.branches, types: ['feature'] } }), /does not follow/);
  for (const id of ['CU-86abc123', 'CU-14ze67xjm9y', 'CU-8xdfdjbgd', 'KYS-42']) assert.equal(branchProblem(`fix/${id}-a`, DEFAULTS), null, id);
  for (const id of ['CU-0trial', 'CU-1', 'CU-trials']) assert.notEqual(branchProblem(`fix/${id}-a`, DEFAULTS), null, id);
});

test('a name from the code keeps its capitals at the start of a summary', () => {
  for (const title of ['fix: FormatCallType drops the zone', 'docs: GitHub sign-in steps', 'fix: formatCallType drops the zone']) assert.deepEqual(headerProblems(title, DEFAULTS), [], title);
  for (const title of ['fix: Add a form', 'fix: Added formatCallType']) assert.match(headerProblems(title, DEFAULTS)[0] ?? '', /lower case/, title);
});

test('every cheap check reports in one run, and --keep-going runs every step', () => {
  const cwd = project();
  configure(cwd, { verify: { steps: [{ name: 'one', run: 'node -e "process.exit(1)"' }, { name: 'two', run: 'node -e "process.exit(1)"' }, { name: 'three', run: 'node -e 0' }] } });
  commitAll(cwd, 'chore: set the steps');
  const first = harness(cwd, 'verify');
  assert.match(first.stdout, /one: FAILED/);
  assert.doesNotMatch(first.stdout, /two:/);
  const all = harness(cwd, 'verify', ['--keep-going']);
  assert.equal(all.status, 1);
  assert.match(all.stdout, /one: FAILED[\s\S]*two: FAILED[\s\S]*three: PASSED[\s\S]*verify \(full\): FAILED/);

  writeFileSync(join(cwd, 'a.test.js'), "test.skip('a', () => {});\n");
  writeFileSync(join(cwd, 'b.js'), '// TODO: finish\n');
  const both = harness(cwd, 'verify');
  assert.equal(both.status, 1);
  assert.match(both.stdout, /skipped tests: FAILED[\s\S]*comments: FAILED/);
  assert.doesNotMatch(both.stdout, /(skipped tests|comments): PASSED|one:/);
});

test('verify.yml pins Node to what the project already uses, never to a moving version', () => {
  assert.equal(lowestMajor('>=20'), 20);
  assert.equal(lowestMajor('^22.4.0 || >=24'), 22);
  assert.equal(lowestMajor('18.x'), 20);
  assert.equal(lowestMajor(undefined), null);
  const dir = scratch();
  assert.equal(nodeVersionSetting(dir, {}, '24.3.0'), "node-version: '24'");
  assert.equal(nodeVersionSetting(dir, { engines: { node: '>=22' } }, '26.0.0'), "node-version: '22'");
  workflow(dir, 'ci.yml', 'jobs:\n  a:\n    steps:\n      - with:\n          node-version: 24\n');
  assert.equal(nodeVersionSetting(dir, { engines: { node: '>=22' } }, '26.0.0'), "node-version: '24'");
  writeFileSync(join(dir, '.nvmrc'), 'v22.4\n');
  assert.equal(nodeVersionSetting(dir, {}, '26.0.0'), 'node-version-file: .nvmrc');
  assert.doesNotMatch(read(project(), '.github/workflows/verify.yml'), /lts\/\*/);
});

test('init and doctor keep the branches in verify.yml with the config', () => {
  const text = 'on:\n  pull_request:\n    branches: [main, qa]\n  push:\n    branches: [main, qa]\n';
  assert.deepEqual(missingBranches(text, ['main', 'release/dev']), ['release/dev']);
  assert.match(withBranches(text, ['main', 'release/dev']), /pull_request:\n    branches: \[main, qa, release\/dev\]\n  push:\n    branches: \[main, qa, release\/dev\]/);
  assert.deepEqual(missingBranches(text.replaceAll('[main, qa]', "['**']"), ['main']), []);

  const cwd = project();
  const config = readJson(cwd, 'harness.config.json');
  configure(cwd, { branches: { ...config.branches, base: 'release/dev' } });
  const warned = harness(cwd, 'doctor').stdout;
  assert.match(warned, /! workflow-branches: .*release\/dev/);
  assert.equal(harness(cwd, 'init').status, 0);
  assert.match(read(cwd, '.github/workflows/verify.yml'), /branches: \[main, staging, development, release\/dev\]/);
  assert.match(harness(cwd, 'doctor').stdout, /✓ workflow-branches/);
});

test('the spec rule covers screens, not every file under src', () => {
  const { appPaths } = readJson(project(), 'harness.config.json').e2e;
  const paths = appPaths.length > 0 ? appPaths : assert.fail('no app paths');
  for (const file of ['src/app/page.tsx', 'app/api/items/route.ts', 'src/components/button.css', 'src/features/cart/total.tsx']) assert.ok(matchesAny(file, paths), file);
  for (const file of ['src/lib/format.ts', 'src/server/db.ts']) assert.ok(!matchesAny(file, paths), file);
});

test('the verifier can work with nobody to approve its commands, and still cannot edit', () => {
  const cwd = project({ before: (dir) => {
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeJson(dir, '.claude/settings.json', { permissions: { allow: ['Bash(ls:*)'], deny: ['Bash(git show:*)'] } });
  } });
  const { allow, deny } = readJson(cwd, '.claude/settings.json').permissions;
  assert.ok(allow.includes('Bash(ls:*)') && allow.includes('Bash(git worktree add --detach /tmp/hiro-harness/*)') && allow.includes('Edit(//tmp/hiro-harness/**)'));
  assert.ok(!allow.includes('Bash(git show:*)'), 'a rule the project denied stays denied');
  assert.deepEqual(deny, ['Bash(git show:*)']);
  assert.ok(allow.includes('Bash(pnpm --dir /tmp/hiro-harness/* install --frozen-lockfile)'));
  assert.ok(!allow.some((rule) => /git -C|push|commit|hiro-harness\.mjs (?:pr|promote)/.test(rule)));
  assert.equal(harness(cwd, 'init').status, 0);
  assert.deepEqual(readJson(cwd, '.claude/settings.json').permissions.allow, allow);
  const write = (path, agent) => hook(cwd, 'edit-guard', { tool_name: 'Write', ...agent, tool_input: { file_path: path, content: 'x' } }).status;
  const verifier = { agent_id: 'a1', agent_type: 'independent-verifier' };
  assert.equal(write(join(cwd, 'a.txt'), verifier), 2);
  assert.equal(write(join(scratch(), 'report.md'), verifier), 0);
  assert.equal(write(join(cwd, 'a.txt'), {}), 0);
});

test('the hooks path stays in its own worktree when git keeps settings per worktree', () => {
  const cwd = project();
  git(cwd, 'config', '--unset', 'core.hooksPath');
  git(cwd, 'config', 'extensions.worktreeConfig', 'true');
  assert.equal(harness(cwd, 'init').status, 0);
  assert.equal(git(cwd, 'config', '--worktree', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
  assert.notEqual(git(cwd, 'config', '--local', '--get', 'core.hooksPath').status, 0);
});

test('init reads the CI a project already has', () => {
  const dir = scratch();
  workflow(dir, 'ci.yml', 'on: pull_request\njobs:\n  a:\n    steps:\n      - run: pnpm lint\n      - run: pnpm run test\n      - run: pnpm run build:docs\n');
  workflow(dir, 'title.yml', 'on: pull_request\njobs:\n  t:\n    steps:\n      - uses: amannn/action-semantic-pull-request@v5\n        with:\n          types: |\n            feat\n            fix\n            chore\n          requireScope: false\n');
  assert.deepEqual(repeatedWork(dir, ['lint', 'test', 'build']), [{ file: '.github/workflows/ci.yml', scripts: ['lint', 'test'] }]);
  assert.deepEqual(titleTypes(dir)?.types, ['feat', 'fix', 'chore']);
  assert.equal(titleTypes(scratch()), null);
});

test('doctor knows the scripts Windows cannot run, and an axe version old Node can', () => {
  for (const script of ['./node_modules/.bin/next build', 'NODE_ENV=test vitest', 'tsc && ./check.sh']) assert.ok(needsPosixShell(script), script);
  for (const script of ['next build', 'vitest run --mode=ci', undefined]) assert.ok(!needsPosixShell(script), script);
  const cwd = project();
  const { e2e } = readJson(cwd, 'harness.config.json');
  configure(cwd, { e2e: { ...e2e, requireAxe: true } });
  writeJson(cwd, 'package.json', { ...readJson(cwd, 'package.json'), engines: { node: '>=20' } });
  assert.match(harness(cwd, 'doctor').stdout, /@axe-core\/playwright@~4\.13\.0/);
});
