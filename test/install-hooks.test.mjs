import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitAll, git, harness, project, readJson, run, scratch } from './support.mjs';

test('a fresh worktree with no node_modules: a commit is refused with the install command', () => {
  const cwd = project();
  const tree = join(scratch(), 'wt');
  assert.equal(git(cwd, 'worktree', 'add', '-q', tree, '-b', 'feature/ABC-2-other', 'development').status, 0);
  writeFileSync(join(tree, 'a.txt'), 'one');
  const refused = commitAll(tree, 'feat: add a file');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /hiro-harness is not installed in this checkout.*Install the dependencies: pnpm install/s);
});

test('the prepare line exits 0 outside a git repository', () => {
  const cwd = project();
  const { prepare } = readJson(cwd, 'package.json').scripts;
  const docker = scratch();
  assert.equal(run(docker, 'sh', ['-c', prepare]).status, 0, 'a Docker build or a production install has no .git');
});

test('husky projects get the calls appended once', () => {
  const cwd = project({
    before: (dir) => {
      mkdirSync(join(dir, '.husky'));
      writeFileSync(join(dir, '.husky/pre-commit'), 'npx lint-staged\n');
      git(dir, 'config', 'core.hooksPath', '.husky/_');
    },
  });
  assert.equal(harness(cwd, 'init').status, 0);
  const preCommit = readFileSync(join(cwd, '.husky/pre-commit'), 'utf8');
  assert.match(preCommit, /^npx lint-staged\n/);
  assert.equal(preCommit.match(/\.githooks\/pre-commit/g).length, 1);
  assert.ok(existsSync(join(cwd, '.husky/commit-msg')));
  assert.equal(git(cwd, 'config', '--get', 'core.hooksPath').stdout.trim(), '.husky/_');
  assert.equal(readJson(cwd, 'harness.config.json').hooks, 'integrate');
});

test('an old install moves to .githooks', () => {
  const cwd = project();
  git(cwd, 'config', 'core.hooksPath', 'node_modules/hiro-harness/git-hooks');
  const pkg = readJson(cwd, 'package.json');
  pkg.scripts.prepare = 'hiro-harness setup';
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg));
  assert.equal(harness(cwd, 'init').status, 0);
  assert.equal(git(cwd, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
  assert.equal(readJson(cwd, 'package.json').scripts.prepare, 'git config core.hooksPath .githooks || exit 0');
});

test('settings hook commands run the node launcher, with no POSIX shell tests', () => {
  const cwd = project();
  const settings = readFileSync(join(cwd, '.claude/settings.json'), 'utf8');
  assert.doesNotMatch(settings, /\[ -f|grep/);
  assert.match(settings, /node \\"\$\{CLAUDE_PROJECT_DIR:-\.\}\/\.claude\/harness-hook\.mjs\\" stop/);
  // The launcher passes a refusal through from the installed package.
  rmSync(join(cwd, 'state'));
  const refused = run(cwd, process.execPath, ['.claude/harness-hook.mjs', 'bash-guard'], { input: JSON.stringify({ cwd, tool_input: { command: 'git commit --no-verify -m x' } }) });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--no-verify/);
});

test('the CI workflow is read-only, cancels only PR runs, and has one gate to require', () => {
  const cwd = project();
  const workflow = readFileSync(join(cwd, '.github/workflows/verify.yml'), 'utf8');
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(workflow, /group: verify-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/);
  assert.match(workflow, /\n {2}gate:\n {4}needs: \[verify\]\n {4}if: always\(\)/);
  assert.match(workflow, /needs\.verify\.result \}\}" != 'success'/);
  assert.match(workflow, /HARNESS_TOKEN/, 'a private harness repository needs a token to install');
  assert.doesNotMatch(workflow, /\{\{[A-Z]/, 'every placeholder filled');
});

test('init says what CI needs when the harness comes from GitHub', () => {
  const cwd = project();
  const pkg = readJson(cwd, 'package.json');
  pkg.devDependencies['hiro-harness'] = 'github:HiroLabz/hiro-harness#v0.4.0';
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg));
  assert.match(harness(cwd, 'init').stdout, /HARNESS_TOKEN/);
});

test('init fills every placeholder, and AGENTS.md carries the tiers and the new rules', () => {
  const cwd = project();
  for (const path of ['AGENTS.md', 'CLAUDE.md', '.github/pull_request_template.md', '.github/workflows/verify.yml', '.claude/skills/harness-setup/SKILL.md', '.claude/skills/verify-app/SKILL.md', '.claude/harness-hook.mjs', '.githooks/pre-commit']) {
    assert.doesNotMatch(readFileSync(join(cwd, path), 'utf8'), /\{\{[A-Z_]+\}\}/, path);
  }
  const agents = readFileSync(join(cwd, 'AGENTS.md'), 'utf8');
  for (const text of [/pnpm run verify:changed/, /pnpm run verify:staged/, /### Escalation/, /### Working beside other sessions/, /never `git add -A`/, /## Conventions that look like bugs/, /compared with the base branch/]) {
    assert.match(agents, text);
  }
  const claude = readFileSync(join(cwd, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /`harness-setup`/);
  assert.match(claude, /changed tier/);
});

test('a fresh clone gets its hooks switched on at session start, so a commit before install is refused', () => {
  const cwd = project();
  const clone = join(scratch(), 'clone');
  assert.equal(git(cwd, 'clone', '-q', cwd, clone).status, 0);
  git(clone, 'config', 'user.name', 'Test');
  git(clone, 'config', 'user.email', 'test@example.com');
  const started = run(clone, process.execPath, ['.claude/harness-hook.mjs', 'session-start'], { input: '{}' });
  assert.match(started.stdout, /not installed/);
  assert.equal(git(clone, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
  writeFileSync(join(clone, 'a.txt'), 'one');
  const refused = commitAll(clone, 'feat: add a file');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Install the dependencies/);
});

test('the lefthook snippet hands pre-push its stdin, and doctor checks for it', () => {
  const cwd = project({ before: (dir) => writeFileSync(join(dir, 'lefthook.yml'), 'pre-commit:\n  commands: {}\n') });
  const notes = harness(cwd, 'init').stdout;
  assert.match(notes, /pre-push:\n\s+commands:\n\s+hiro-harness:\n\s+run: sh \.githooks\/pre-push\n\s+use_stdin: true/);
  writeFileSync(join(cwd, 'lefthook.yml'), ['pre-commit', 'commit-msg', 'pre-push'].map((hook) => `${hook}:\n  commands:\n    hiro-harness:\n      run: sh .githooks/${hook}\n`).join(''));
  assert.match(harness(cwd, 'doctor').stdout, /✗ hooks-path: .*use_stdin/);
});

test('init --hooks lefthook writes lefthook.yml calling the harness, and hands the hooks over from core.hooksPath', () => {
  const cwd = project();
  assert.equal(git(cwd, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
  const result = harness(cwd, 'init', ['--hooks', 'lefthook']);
  assert.equal(result.status, 0, result.stderr);
  const yml = readFileSync(join(cwd, 'lefthook.yml'), 'utf8');
  assert.match(yml, /pre-commit:[\s\S]*run: sh \.githooks\/pre-commit/);
  assert.match(yml, /commit-msg:[\s\S]*run: sh \.githooks\/commit-msg \{1\}/);
  assert.match(yml, /pre-push:[\s\S]*run: sh \.githooks\/pre-push \{1\} \{2\}[\s\S]*use_stdin: true/);
  assert.equal(readJson(cwd, 'harness.config.json').hooks, 'lefthook');
  assert.equal(git(cwd, 'config', '--get', 'core.hooksPath').stdout.trim(), '', 'lefthook installs into .git/hooks, which core.hooksPath would hide');
  assert.match(result.stdout, /pnpm exec lefthook install/);

  // Until lefthook has installed its hooks, doctor says the hooks are off and how to fix it.
  const doctor = harness(cwd, 'doctor');
  assert.match(doctor.stdout + doctor.stderr, /lefthook has not installed the git hooks.*pnpm exec lefthook install/s);

  // A second run keeps the project's own lefthook.yml.
  writeFileSync(join(cwd, 'lefthook.yml'), `${yml}\n# ours\n`);
  harness(cwd, 'init', ['--hooks', 'lefthook']);
  assert.match(readFileSync(join(cwd, 'lefthook.yml'), 'utf8'), /# ours/);
});
