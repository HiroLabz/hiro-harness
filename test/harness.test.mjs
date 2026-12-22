// The harness driven end to end in scratch repositories: payloads piped to the hooks, real
// commits, real pushes to a local bare remote. Helpers are in support.mjs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/lib/config.mjs';
import { branchProblem, commitProblems, headerProblems, issueIdFromBranch } from '../src/lib/rules.mjs';
import { parseCommands } from '../src/lib/shell.mjs';
import { unexplainedSkips } from '../src/lib/tests-scan.mjs';
import { BRANCH, REPO, addPackage, commitAll, ghStub, git, harness, hook, project, read, readJson, run, writeJson } from './support.mjs';

// --- reading shell commands --------------------------------------------------------------------

test('a quoted string is one word, so a mention is never a command', () => {
  assert.deepEqual(parseCommands('git commit -m "gh pr create"'), [['git', 'commit', '-m', 'gh pr create']]);
});

test('chained commands are separate, and prefixes are dropped', () => {
  assert.deepEqual(parseCommands('echo hi && FOO=1 sudo git push --no-verify; ls'), [
    ['echo', 'hi'],
    ['git', 'push', '--no-verify'],
    ['ls'],
  ]);
});

test('a heredoc body is data', () => {
  assert.deepEqual(parseCommands("cat <<'EOF'\ngh pr create\nEOF\necho done"), [['cat'], ['echo', 'done']]);
});

test('a command substitution runs, and its heredoc may hold an unbalanced bracket', () => {
  const commands = parseCommands('git commit -m "$(cat <<\'EOF\'\nfix (thing\nEOF\n)" && git push');
  assert.deepEqual(commands, [['cat'], ['git', 'commit', '-m', '$()'], ['git', 'push']]);
});

// --- the rules ---------------------------------------------------------------------------------

test('branch names carry a type, the issue id and a slug', () => {
  assert.equal(branchProblem('feature/ABC-123-add-login-form', DEFAULTS), null);
  assert.equal(branchProblem('fix/WOB-7-crash', DEFAULTS), null);
  assert.equal(issueIdFromBranch('fix/WOB-7-crash', DEFAULTS), 'WOB-7');
  for (const bad of ['add-login', 'feature/add-login', 'feature/ABC-123', 'feature/abc-123-x', 'chore/ABC-1-x', 'feature/ABC-1-Add_Thing']) {
    assert.match(branchProblem(bad, DEFAULTS), /does not follow the pattern/, bad);
  }
});

test('commit headers follow the convention', () => {
  assert.deepEqual(headerProblems('feat(auth): add password reset form', DEFAULTS), []);
  assert.deepEqual(headerProblems('fix!: drop the legacy endpoint', DEFAULTS), []);
  assert.match(headerProblems('added a form', DEFAULTS)[0], /not in the form/);
  assert.match(headerProblems('feature: add a form', DEFAULTS)[0], /not in the form/);
  assert.match(headerProblems('feat: Add a form', DEFAULTS)[0], /lower case/);
  assert.match(headerProblems('feat: add a form.', DEFAULTS)[0], /full stop/);
  assert.match(headerProblems(`feat: ${'a'.repeat(80)}`, DEFAULTS)[0], /limit is 72/);
});

test('commit messages: blank second line, comments ignored, git\'s own messages exempt', () => {
  assert.deepEqual(commitProblems('fix: handle empty upload\n\nThe body.\n# a comment', DEFAULTS), []);
  assert.match(commitProblems('fix: handle empty upload\nno blank line', DEFAULTS)[0], /second line blank/);
  assert.deepEqual(commitProblems("Merge branch 'development' into feature/ABC-1-x", DEFAULTS), []);
  assert.match(commitProblems('# only a comment', DEFAULTS)[0], /empty/);
});

test('a skip needs a recorded reason', () => {
  assert.equal(unexplainedSkips("it.skip('a', () => {});\n  xit('b');\ndescribe.only('c');").length, 3);
  assert.equal(unexplainedSkips("// harness-allow: flaky upstream, ABC-9\nit.skip('a', () => {});").length, 0);
  assert.equal(unexplainedSkips("it('skips nothing', () => {});\nexit(1);").length, 0);
});

// --- the installer -----------------------------------------------------------------------------

test('install detects the stack, and a second run changes nothing it does not own', () => {
  const cwd = project({
    before: (dir) => {
      writeFileSync(join(dir, 'AGENTS.md'), '# Our notes\n\nKeep me.\n');
      mkdirSync(join(dir, '.claude'));
      writeJson(dir, '.claude/settings.json', { permissions: { allow: ['Bash(ls:*)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo theirs' }] }] } });
    },
  });
  const fresh = readJson(cwd, 'harness.config.json');
  assert.equal(fresh.preset, 'nextjs');
  assert.equal(fresh.e2e.requireScreenshots, true, 'a web app must prove its work in a browser');
  assert.equal(git(cwd, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');

  const again = harness(cwd, 'init');
  assert.equal(again.status, 0, again.stderr);

  const agents = readFileSync(join(cwd, 'AGENTS.md'), 'utf8');
  assert.match(agents, /^# Our notes\n\nKeep me\./);
  assert.equal(agents.match(/hiro-harness:start/g).length, 1);
  assert.match(agents, /feature\/CU-86abc123-add-login-form/);
  assert.match(agents, /### Prove it in the browser/);
  assert.match(agents, /pnpm run test:e2e/);
  assert.match(readFileSync(join(cwd, '.github/pull_request_template.md'), 'utf8'), /## Screenshots/);
  const workflow = readFileSync(join(cwd, '.github/workflows/verify.yml'), 'utf8');
  assert.match(workflow, /pnpm exec playwright install --with-deps chromium/);
  assert.match(workflow, /actions\/upload-artifact@v4/);

  const settings = readJson(cwd, '.claude/settings.json');
  assert.equal(settings.permissions.allow[0], 'Bash(ls:*)', 'the project\'s own rule stays first');
  assert.deepEqual(Object.keys(settings.permissions), ['allow']);
  assert.equal(settings.hooks.Stop.length, 2);
  assert.equal(settings.hooks.Stop[0].hooks[0].command, 'echo theirs');
  assert.equal(settings.hooks.PreToolUse.length, 2);

  // The skills: SKILL.md is the harness's, app.md is the project's.
  const skill = readFileSync(join(cwd, '.claude/skills/verify-app/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: verify-app\ndescription: /, 'Claude Code needs the frontmatter first');
  assert.match(skill, /pnpm exec playwright test/);
  assert.doesNotMatch(skill + readFileSync(join(cwd, '.claude/skills/maintain-docs/SKILL.md'), 'utf8'), /\{\{/);
  assert.match(readFileSync(join(cwd, 'CLAUDE.md'), 'utf8'), /`verify-app`/);

  // The project's own config survives an upgrade.
  assert.deepEqual(readJson(cwd, 'harness.config.json').verify.steps, [{ name: 'check', run: 'node check.mjs' }]);
  assert.deepEqual(readJson(cwd, 'package.json').scripts, { verify: 'hiro-harness verify', 'verify:changed': 'hiro-harness verify --changed', 'verify:staged': 'hiro-harness verify --staged', 'verify:fast': 'hiro-harness verify --fast', pr: 'hiro-harness pr', promote: 'hiro-harness promote', prepare: 'git config core.hooksPath .githooks || exit 0' });
  assert.ok(!existsSync(join(cwd, '.harness')), 'no harness code is copied into the project');
});

test('init refreshes its own skills and keeps what the project wrote', () => {
  const cwd = project({
    before: (dir) => {
      mkdirSync(join(dir, '.claude/skills/maintain-docs'), { recursive: true });
      writeFileSync(join(dir, '.claude/skills/maintain-docs/SKILL.md'), '---\nname: maintain-docs\ndescription: ours\n---\nOur own docs skill.\n');
    },
  });
  writeFileSync(join(cwd, '.claude/skills/verify-app/app.md'), '# Our app\n\npnpm dev, then sign in as ada@example.com\n');
  writeFileSync(join(cwd, '.claude/skills/verify-app/SKILL.md'), '---\nname: verify-app\n---\n<!-- hiro-harness:managed (0.0.1) -->\nAn old version.\n');

  const again = harness(cwd, 'init');
  assert.equal(again.status, 0, again.stderr);
  assert.match(readFileSync(join(cwd, '.claude/skills/verify-app/SKILL.md'), 'utf8'), /# Verify in the running app/);
  assert.match(readFileSync(join(cwd, '.claude/skills/verify-app/app.md'), 'utf8'), /sign in as ada@example\.com/);
  assert.equal(readFileSync(join(cwd, '.claude/skills/maintain-docs/SKILL.md'), 'utf8'), '---\nname: maintain-docs\ndescription: ours\n---\nOur own docs skill.\n');
  assert.match(again.stdout, /already has its own "maintain-docs" skill/);
});

test('init keeps one copy of the blast-radius, correct and feature-map methods, and the feature map once', () => {
  const cwd = project();
  const methods = '.claude/skills/engineering/methods';
  for (const name of ['blast-radius', 'correct', 'maintain-verification-skill']) {
    assert.doesNotMatch(read(cwd, `${methods}/${name}.md`), /\{\{[A-Z_]+\}\}/, `${name} has no unfilled placeholder`);
    assert.match(read(cwd, '.claude/skills/engineering/SKILL.md'), new RegExp(`\`${name}\\.md\``), `${name} is in the method table`);
  }
  for (const skill of ['blast-radius', 'correct', 'maintain-feature-map']) assert.ok(!existsSync(join(cwd, `.claude/skills/${skill}`)), `${skill} is not a second copy`);
  assert.match(read(cwd, `${methods}/blast-radius.md`), /`pnpm run pr` refuses an empty section/);
  assert.match(read(cwd, '.claude/skills/verify-app/features/README.md'), /## What proves it worked/);
  assert.match(read(cwd, '.github/pull_request_template.md'), /^## Blast radius$/m);
  assert.match(read(cwd, 'CLAUDE.md'), /methods\/blast-radius\.md/);

  writeFileSync(join(cwd, '.claude/skills/verify-app/features/README.md'), '# Feature map\n\n- [Sign in](sign-in.md)\n');
  writeFileSync(join(cwd, '.github/pull_request_template.md'), '## Acceptance criteria\n\n## Screenshots\n\n## Affected boundaries\n\n## AI review\n');
  const again = harness(cwd, 'init');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(read(cwd, '.claude/skills/verify-app/features/README.md'), '# Feature map\n\n- [Sign in](sign-in.md)\n');
  assert.match(again.stdout, /rename "## Affected boundaries" to "## Blast radius"/);
  writeFileSync(join(cwd, '.github/pull_request_template.md'), '## Acceptance criteria\n\n## Screenshots\n\n## AI review\n');
  assert.match(harness(cwd, 'init').stdout, /needs these sections in a PR body: "## Blast radius"/);
});

test('a dry run reports what would change and writes nothing', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-test-'));
  writeJson(cwd, 'package.json', { name: 'demo', private: true });
  mkdirSync(join(cwd, 'apps/web'), { recursive: true });
  writeJson(cwd, 'apps/web/package.json', { name: 'web', dependencies: { next: '16.0.0' } });
  const before = readFileSync(join(cwd, 'package.json'), 'utf8');

  const dry = run(cwd, process.execPath, [join(REPO, 'bin/hiro-harness.mjs'), 'init', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /DRY RUN, nothing was written/);
  assert.match(dry.stdout, /preset: nextjs/, 'a monorepo is read through its workspace packages');
  assert.match(dry.stdout, /would create {2,}harness\.config\.json/);
  assert.match(dry.stdout, /would create {2,}a git repository/);
  assert.match(dry.stdout, /hiro-harness is not a dev dependency of this project yet/);
  for (const path of ['.git', 'harness.baseline.json', 'harness.config.json', 'AGENTS.md', 'CLAUDE.md', '.claude', '.github', 'docs']) {
    assert.ok(!existsSync(join(cwd, path)), `${path} must not exist after a dry run`);
  }
  assert.equal(readFileSync(join(cwd, 'package.json'), 'utf8'), before);
});

test('a fresh clone with no node_modules: told to install, guards open, Stop refuses once', () => {
  const cwd = project();
  rmSync(join(cwd, 'node_modules'), { recursive: true });
  const { hooks } = readJson(cwd, '.claude/settings.json');
  // Claude Code runs each hook command through the shell, with the payload on stdin.
  const fire = (command, payload = {}) =>
    run(cwd, 'sh', ['-c', command], { input: JSON.stringify(payload), env: { ...process.env, CLAUDE_PROJECT_DIR: cwd } });

  const started = fire(hooks.SessionStart[0].hooks[0].command);
  assert.equal(started.status, 0);
  assert.match(started.stdout, /hiro-harness is not installed in this checkout.*pnpm install/);

  // The guards can't judge anything, and must not block the install itself.
  assert.equal(fire(hooks.PreToolUse[0].hooks[0].command, { tool_input: { command: 'pnpm install' } }).status, 0);

  const stop = hooks.Stop[0].hooks[0].command;
  assert.equal(fire(stop).status, 0, 'nothing uncommitted: the turn may end');
  writeFileSync(join(cwd, 'a.txt'), 'changed');
  const refused = fire(stop, { stop_hook_active: false });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /verify: DID NOT RUN.*not verified.*pnpm install/);
  assert.equal(fire(stop, { stop_hook_active: true }).status, 0, 'it blocks once, never in a loop');
});

test('install picks the react-native and node presets from the dependencies', () => {
  for (const [dependencies, preset, steps] of [
    [{ expo: '54.0.0' }, 'react-native', ['typecheck', 'lint', 'test']],
    [{ fastify: '5.0.0' }, 'node', ['typecheck', 'lint', 'test', 'build']],
  ]) {
    const cwd = mkdtempSync(join(tmpdir(), 'harness-test-'));
    writeJson(cwd, 'package.json', { name: 'demo', dependencies });
    writeFileSync(join(cwd, 'package-lock.json'), '{}');
    addPackage(cwd);
    const installed = harness(cwd, 'init');
    assert.equal(installed.status, 0, installed.stderr);
    const config = readJson(cwd, 'harness.config.json');
    assert.equal(config.preset, preset);
    assert.deepEqual(config.verify.steps.map((step) => step.run), steps.map((name) => `npm run ${name}`));
    assert.match(installed.stdout, /package.json has no "typecheck" script/);
    // No browser to prove anything in: the Playwright rule is for web apps.
    assert.equal(config.e2e.requireScreenshots, false);
    assert.doesNotMatch(readFileSync(join(cwd, 'AGENTS.md'), 'utf8'), /Prove it in the browser|\{\{/);
    assert.doesNotMatch(readFileSync(join(cwd, '.github/pull_request_template.md'), 'utf8'), /## Screenshots|\{\{/);
    assert.doesNotMatch(readFileSync(join(cwd, '.github/workflows/verify.yml'), 'utf8'), /playwright|\{\{[A-Z]/);
    assert.match(readFileSync(join(cwd, 'AGENTS.md'), 'utf8'), /npm run verify {11,}# the full gate/);
    assert.ok(existsSync(join(cwd, '.git')), 'a new project gets a git repository');
  }
});

// --- the Bash guard ----------------------------------------------------------------------------

test('the Bash guard refuses what steps around the workflow', () => {
  const cwd = project();
  const refused = [
    ['git commit --no-verify -m "fix: x"', /--no-verify/],
    ['git add a.ts && git commit -anm "fix: x"', /--no-verify/],
    ['git push --no-verify origin HEAD', /--no-verify/],
    ['git -c core.hooksPath=/dev/null commit -m "fix: x"', /core\.hooksPath/],
    ['git config core.hooksPath /dev/null', /core\.hooksPath/],
    ['git config --unset core.hooksPath', /core\.hooksPath/],
    ['git checkout -b my-feature', /does not follow the pattern/],
    ['git switch -c feature/add-login origin/development', /does not follow the pattern/],
    ['git worktree add ../wt -b quick-fix origin/development', /does not follow the pattern/],
    ['git branch -m new-name', /does not follow the pattern/],
    ['gh pr create --fill', /pnpm run pr --title/],
    ['cd app && gh -R owner/repo pr create --title x', /pnpm run pr --title/],
    ['pnpm run verify --allow-drop "tidy"', /person's decision/],
    ['node node_modules/hiro-harness/bin/hiro-harness.mjs verify --allow-drop tidy', /person's decision/],
    ['echo "$(git commit --no-verify -m x)"', /--no-verify/],
    ["bash -c 'git commit --no-verify -m x'", /--no-verify/],
    ['eval "gh pr create --fill"', /pnpm run pr --title/],
  ];
  for (const [command, reason] of refused) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 2, `should refuse: ${command}`);
    assert.match(result.stderr, reason, command);
  }
});

test('the Bash guard sees through shell keywords, wrappers, abbreviations and other routes to the hooks', () => {
  const cwd = project();
  const refused = [
    ['if git commit --no-verify -m x; then echo ok; fi', /--no-verify/],
    ['! git push --no-verify origin HEAD', /--no-verify/],
    ['{ git commit --no-verify -m x; }', /--no-verify/],
    ['while true; do git commit -n -m x; done', /--no-verify/],
    ['timeout 60 git commit --no-verify -m x', /--no-verify/],
    ['nice -n 5 git push --no-verify', /--no-verify/],
    ['echo x | xargs git commit --no-verify -m', /--no-verify/],
    ["bash -ec 'git commit --no-verify -m x'", /--no-verify/],
    ["sh -xc 'git push --no-verify'", /--no-verify/],
    ['git commit --no-verif -m x', /--no-verify/],
    ['git push --no-ver origin HEAD', /--no-verify/],
    ['git merge --no-verify feature/ABC-1-x', /--no-verify/],
    ['git config --unset-all core.hooksPath', /core\.hooksPath/],
    ['git config unset core.hooksPath', /core\.hooksPath/],
    ['git config --remove-section core', /core\.hooksPath/],
    ['git --config-env=core.hooksPath=HOOKS commit -m x', /core\.hooksPath/],
    ['GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x', /core\.hooksPath/],
    ["echo '{}' > harness.baseline.json", /harness\.baseline\.json is written by/],
    ['echo "{}" | tee harness.baseline.json', /harness\.baseline\.json is written by/],
    ['cp /tmp/b.json harness.baseline.json', /harness\.baseline\.json is written by/],
    ["sed -i '' 's/a/b/' harness.baseline.json", /harness\.baseline\.json is written by/],
    ['echo abc > .git/harness/last-pass', /verify record by hand/],
    ['printf x >> "$(git rev-parse --git-dir)/harness/last-changed-pass"', /verify record by hand/],
    ['rm -rf .githooks', /\.githooks/],
    ['chmod -x .githooks/pre-commit', /\.githooks/],
  ];
  for (const [command, reason] of refused) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 2, `should refuse: ${command}`);
    assert.match(result.stderr, reason, command);
  }
  const allowed = [
    'grep -- --no-verify README.md',
    'git log --grep=no-verify',
    'cat harness.baseline.json',
    'git diff harness.baseline.json',
    'ls .githooks',
    'cat .git/harness/last-pass',
    'git config --get core.hooksPath',
    'git config --list',
    'timeout 600 pnpm run verify',
    'if git diff --quiet; then echo clean; fi',
    'git commit -m "docs: never echo > harness.baseline.json or rm .githooks"',
    'git merge --no-ff feature/ABC-1-x',
    'git log --no-walk HEAD',
    'pnpm test 2>&1 > /tmp/out.txt',
  ];
  for (const command of allowed) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 0, `should allow: ${command}\n${result.stderr}`);
  }
});

test('the Bash guard lets ordinary work, and mere mentions, through', () => {
  const cwd = project();
  const allowed = [
    'git commit -m "fix(upload): accept files up to the limit"',
    'git commit -m "docs: say never to use gh pr create or --no-verify"',
    'git commit -m "-n"',
    'git commit -am "fix: x"',
    'git push -u origin feature/ABC-123-add-thing',
    'git push -n origin HEAD',
    'git switch -c fix/ABC-9-crash-on-empty origin/development',
    'git worktree add ../demo-ABC-9 -b feature/ABC-9-export origin/development',
    'git checkout development',
    'git branch -d feature/ABC-1-old',
    'git branch --show-current',
    'git config --get core.hooksPath',
    'gh pr view 12',
    'gh issue create --body "run gh pr create later"',
    'grep -r "gh pr create" docs',
    "cat <<'EOF' > notes.md\ngit commit --no-verify\nEOF",
    'pnpm run verify:fast',
    'grep -rn -- --allow-drop README.md',
    "bash -c 'echo hello'",
    'pnpm run pr --title "feat: add thing" --body-file body.md',
  ];
  for (const command of allowed) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 0, `should allow: ${command}\n${result.stderr}`);
  }
});

test('the guards stay out of a directory with no harness', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-test-'));
  const result = run(cwd, process.execPath, [join(REPO, 'bin/hiro-harness.mjs'), 'hook', 'bash-guard'], { input: JSON.stringify({ cwd, tool_input: { command: 'gh pr create' } }) });
  assert.equal(result.status, 0);
});

// --- the edit guard ----------------------------------------------------------------------------

test('the edit guard refuses a hand-edited baseline and a new skip', () => {
  const cwd = project();
  const baseline = hook(cwd, 'edit-guard', { tool_input: { file_path: join(cwd, 'harness.baseline.json'), content: '{}' } });
  assert.equal(baseline.status, 2);
  assert.match(baseline.stderr, /never by hand/);

  const skip = hook(cwd, 'edit-guard', { tool_input: { file_path: 'src/a.test.ts', old_string: "it('a'", new_string: "it.skip('a'" } });
  assert.equal(skip.status, 2);
  assert.match(skip.stderr, /skips or focuses a test/);

  const multi = hook(cwd, 'edit-guard', { tool_input: { file_path: 'src/a.spec.tsx', edits: [{ old_string: 'a', new_string: 'describe.only(' }] } });
  assert.equal(multi.status, 2);

  for (const tool_input of [
    { file_path: 'src/a.test.ts', content: "it('adds', () => { expect(add(1, 2)).toBe(3); });" },
    { file_path: 'src/a.test.ts', content: "// harness-allow: needs the staging API, ABC-4\nit.skip('calls the API', () => {});" },
    { file_path: 'src/notes.ts', content: "const text = 'it.skip(';" },
  ]) {
    assert.equal(hook(cwd, 'edit-guard', { tool_input }).status, 0, JSON.stringify(tool_input));
  }
});

// --- the git hooks -----------------------------------------------------------------------------

test('a commit needs a conventional message, and gets its issue id from the branch', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'a.txt'), 'one');
  const bad = commitAll(cwd, 'Added a file');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not in the form <type>/);

  const good = commitAll(cwd, 'feat: add a file');
  assert.equal(good.status, 0, good.stderr);
  assert.match(git(cwd, 'log', '-1', '--format=%B').stdout, /^feat: add a file\n\nRefs: ABC-123\n/);

  writeFileSync(join(cwd, 'a.txt'), 'two');
  assert.equal(commitAll(cwd, 'fix: correct the file (ABC-123)').status, 0);
  assert.doesNotMatch(git(cwd, 'log', '-1', '--format=%B').stdout, /Refs:/);
});

test('no commit on a protected branch, or on a branch outside the pattern', () => {
  const cwd = project();
  git(cwd, 'switch', '-q', 'development');
  writeFileSync(join(cwd, 'a.txt'), 'one');
  const onProtected = commitAll(cwd, 'feat: add a file');
  assert.equal(onProtected.status, 1);
  assert.match(onProtected.stderr, /"development" is a protected branch/);

  git(cwd, 'switch', '-q', '-c', 'quick-fix');
  const offPattern = commitAll(cwd, 'feat: add a file');
  assert.equal(offPattern.status, 1);
  assert.match(offPattern.stderr, /does not follow the pattern/);
});

test('no push to a protected branch that exists, or of a branch outside the pattern', () => {
  const cwd = project();
  const remote = mkdtempSync(join(tmpdir(), 'harness-remote-'));
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);

  // Starting a project: the protected branches may be created on the remote.
  assert.equal(git(cwd, 'push', '-q', 'origin', 'main', 'development').status, 0);

  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, 'feat: add a file').status, 0);
  assert.equal(git(cwd, 'push', '-q', '-u', 'origin', BRANCH).status, 0);

  const toProtected = git(cwd, 'push', 'origin', `${BRANCH}:development`);
  assert.equal(toProtected.status, 1);
  assert.match(toProtected.stderr, /"development" is a protected branch/);

  const offPattern = git(cwd, 'push', 'origin', `${BRANCH}:quick-fix`);
  assert.equal(offPattern.status, 1);
  assert.match(offPattern.stderr, /does not follow the pattern/);
});

// --- verify ------------------------------------------------------------------------------------

test('verify fails on a skipped test, a failing step, and a gate with no steps', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.test.ts'), "it.skip('adds', () => {});\n");
  const skipped = harness(cwd, 'verify');
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /src\/a\.test\.ts:1\s+it\.skip/);

  writeFileSync(join(cwd, 'src/a.test.ts'), "it('adds', () => {});\n");
  writeFileSync(join(cwd, 'state'), 'fail');
  const failing = harness(cwd, 'verify');
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /check: FAILED/);
  assert.match(failing.stdout, /verify \(full\): FAILED/);

  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, verify: { steps: [] } });
  const empty = harness(cwd, 'verify');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no verify\.steps/);
});

test('every Playwright spec must capture a screenshot', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'e2e'));
  writeFileSync(join(cwd, 'e2e/reset.spec.ts'), "test('sends a reset link', async ({ page }) => { await page.goto('/reset'); });\n");
  const none = harness(cwd, 'verify');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /screenshots: FAILED\n {2}e2e\/reset\.spec\.ts/);
  assert.match(none.stderr, /test-results\/screenshots\/<ISSUE-ID>/);

  writeFileSync(join(cwd, 'e2e/reset.spec.ts'), "test('sends a reset link', async ({ page }) => {\n  await page.goto('/reset');\n  await page.screenshot({ path: 'test-results/screenshots/ABC-123/reset-link-sent.png', fullPage: true });\n});\n");
  const captured = harness(cwd, 'verify');
  assert.equal(captured.status, 0, captured.stderr);
  assert.match(captured.stdout, /screenshots: PASSED \(1 of 1 Playwright specs capture one\)/);

  writeFileSync(join(cwd, 'e2e/api.spec.ts'), "// harness-allow-no-screenshot: checks a JSON endpoint, nothing is rendered\ntest('returns 401', async ({ request }) => {});\n");
  assert.equal(harness(cwd, 'verify').status, 0);

  // A spec from before the harness is exempt while the baseline lists it, and leaves the
  // list for good once it captures a screenshot.
  writeFileSync(join(cwd, 'e2e/old.spec.ts'), "test('old', async ({ page }) => {});\n");
  const baseline = readJson(cwd, 'harness.baseline.json');
  writeJson(cwd, 'harness.baseline.json', { ...baseline, testFiles: 3, testCases: 3, screenshotExempt: ['e2e/old.spec.ts'] });
  const exempt = harness(cwd, 'verify');
  assert.equal(exempt.status, 0, exempt.stderr);
  assert.match(exempt.stdout, /1 older specs are exempt/);
  writeFileSync(join(cwd, 'e2e/old.spec.ts'), "test('old', async ({ page }) => { await page.screenshot({ path: 'x.png' }); });\n");
  assert.equal(harness(cwd, 'verify').status, 0);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').screenshotExempt, []);
  writeFileSync(join(cwd, 'e2e/old.spec.ts'), "test('old', async ({ page }) => {});\n");
  assert.match(harness(cwd, 'verify').stderr, /screenshots: FAILED\n {2}e2e\/old\.spec\.ts/);
  writeFileSync(join(cwd, 'e2e/old.spec.ts'), "test('old', async ({ page }) => { await page.screenshot({ path: 'x.png' }); });\n");

  // A project that turns the rule off is not held to it.
  writeFileSync(join(cwd, 'e2e/plain.spec.ts'), "test('loads', async ({ page }) => {});\n");
  assert.equal(harness(cwd, 'verify').status, 1);
  const config = readJson(cwd, 'harness.config.json');
  config.e2e.requireScreenshots = false;
  writeJson(cwd, 'harness.config.json', config);
  assert.equal(harness(cwd, 'verify').status, 0);
});

test('--fast skips the slow steps', () => {
  const cwd = project();
  const config = readJson(cwd, 'harness.config.json');
  config.verify.steps.push({ name: 'build', run: 'node -e "process.exit(1)"', fast: false });
  writeJson(cwd, 'harness.config.json', config);
  const fast = harness(cwd, 'verify', ['--fast']);
  assert.equal(fast.status, 0, fast.stderr);
  assert.match(fast.stdout, /build: skipped \(--fast\)/);
  assert.equal(harness(cwd, 'verify').status, 1);
});

// --- the Stop hook -----------------------------------------------------------------------------

test('the Stop hook: silent when nothing changed, blocks on red, passes on green', () => {
  const cwd = project();
  const session = { session_id: 's1' };
  assert.equal(hook(cwd, 'session-start', session).status, 0);

  const untouched = hook(cwd, 'stop', session);
  assert.equal(untouched.status, 0);
  assert.equal(untouched.stdout, '', 'a turn that changed nothing costs nothing');

  writeFileSync(join(cwd, 'state'), 'fail');
  const red = hook(cwd, 'stop', session);
  assert.equal(red.status, 2);
  assert.match(red.stderr, /verify: FAILED \(attempt 1\/2\)\. The work is not done/);
  assert.match(red.stderr, /CHECK-FAILED-MARKER/, 'the agent gets the failure itself');

  writeFileSync(join(cwd, 'state'), 'pass\n');
  const green = hook(cwd, 'stop', session);
  assert.equal(green.status, 0);
  assert.match(JSON.parse(green.stdout).systemMessage, /verify \(changed\): PASSED/);

  const again = hook(cwd, 'stop', session);
  assert.equal(again.stdout, '', 'a tree that already passed is not verified twice');
});

test('the Stop hook hands the agent the failing tests by name, not the log tail', () => {
  const cwd = project();
  const session = { session_id: 's-names' };
  hook(cwd, 'session-start', session);
  const output = [' ✓ test/a.test.ts (40 tests) 90ms', ' FAIL  test/b.test.ts > saves a draft', 'Error: expected 201, got 500', '      Tests  1 failed | 40 passed (41)', ''].join('\n');
  writeFileSync(join(cwd, 'check.mjs'), `process.stdout.write(${JSON.stringify(output)});\nprocess.exit(1);\n`);
  const red = hook(cwd, 'stop', session);
  assert.equal(red.status, 2);
  assert.match(red.stderr, /check: FAILED \([\d.]+s\) `node check\.mjs`\n {2}1 failing test:\n {4}test\/b\.test\.ts > saves a draft/);
  assert.match(red.stderr, /Full log: /);
  assert.doesNotMatch(red.stderr, /test\/a\.test\.ts \(40 tests\)/, 'the passing lines stay in the log');
});

test('verify takes the checkout lock: a second run waits its turn, a dead holder is replaced', () => {
  const cwd = project();
  const gitDir = git(cwd, 'rev-parse', '--absolute-git-dir').stdout.trim();
  const lock = join(gitDir, 'harness/verify.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'pid'), String(process.pid));
  const busy = harness(cwd, 'verify', ['--changed']);
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, new RegExp(`another verify is running in this checkout \\(pid ${process.pid}\\)\\. Wait for it, then run pnpm run verify:changed again`));
  assert.equal(harness(cwd, 'verify', ['--staged']).status, 0, 'the pre-commit tier never waits on the lock');

  writeFileSync(join(lock, 'pid'), '999999');
  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0, 'a lock whose holder died is taken over');
  assert.equal(existsSync(lock), false, 'the run releases the lock');
});

test('the Stop hook stops blocking after two failures, until a person replies', () => {
  const cwd = project();
  const session = { session_id: 's2' };
  hook(cwd, 'session-start', session);
  writeFileSync(join(cwd, 'state'), 'fail');
  assert.equal(hook(cwd, 'stop', session).status, 2);
  assert.equal(hook(cwd, 'stop', session).status, 2);

  const spent = hook(cwd, 'stop', session);
  assert.equal(spent.status, 0);
  const message = JSON.parse(spent.stdout).systemMessage;
  assert.match(message, /FAILED again after blocking 2 times/);
  assert.doesNotMatch(message, /PASSED/);

  hook(cwd, 'user-prompt', session);
  assert.equal(hook(cwd, 'stop', session).status, 2);
});

test('a fix made after the budget is spent is still verified, and reported as a pass', () => {
  const cwd = project();
  const session = { session_id: 's4' };
  hook(cwd, 'session-start', session);
  writeFileSync(join(cwd, 'state'), 'fail');
  assert.equal(hook(cwd, 'stop', session).status, 2);
  assert.equal(hook(cwd, 'stop', session).status, 2);
  writeFileSync(join(cwd, 'state'), 'pass\n');
  const fixed = hook(cwd, 'stop', session);
  assert.equal(fixed.status, 0);
  assert.match(JSON.parse(fixed.stdout).systemMessage, /verify \(changed\): PASSED/);
});

test('session start switches the git hooks on in a fresh clone, and warns on a protected branch', () => {
  const cwd = project();
  git(cwd, 'config', '--unset', 'core.hooksPath');
  git(cwd, 'switch', '-q', 'development');
  const started = hook(cwd, 'session-start', { session_id: 's3' });
  assert.equal(git(cwd, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
  assert.match(started.stdout, /"development", a protected branch/);
});

// --- the pull request --------------------------------------------------------------------------

const BODY = `Closes ABC-123

## What changed and why

Members can add a thing.

## Acceptance criteria

- [x] A member can add a thing: added one in the app, saw the row in \`things\`

## Screenshots

- \`test-results/screenshots/ABC-123/thing-added.png\`: the new thing in the list

## Blast radius

Safe because: the new column is nullable and nothing reads it yet — \`rg things.note\` finds only this PR's form

## AI review

No findings.
`;

function prArgs(cwd, body, title = 'feat: add a thing') {
  writeFileSync(join(tmpdir(), 'harness-body.md'), body);
  return ['--title', title, '--body-file', join(tmpdir(), 'harness-body.md'), '--dry-run'];
}

test('pr refuses until a full verify passed the pushed, clean tree, then attaches the proof', () => {
  const cwd = project();
  const remote = mkdtempSync(join(tmpdir(), 'harness-remote-'));
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  writeFileSync(join(cwd, 'a.txt'), 'one');

  const early = harness(cwd, 'pr', prArgs(cwd, BODY));
  assert.equal(early.status, 1);
  assert.match(early.stderr, /uncommitted changes/);
  assert.match(early.stderr, /HEAD is not pushed/);
  assert.match(early.stderr, /No verify has passed this exact tree/);

  assert.equal(commitAll(cwd, 'feat: add a thing').status, 0);
  assert.equal(git(cwd, 'push', '-q', '-u', 'origin', BRANCH).status, 0);
  // What the Playwright run leaves behind; git ignores test-results/.
  mkdirSync(join(cwd, 'test-results/screenshots/ABC-123'), { recursive: true });
  writeFileSync(join(cwd, 'test-results/screenshots/ABC-123/thing-added.png'), 'png');

  // A fast pass is not a full pass.
  assert.equal(harness(cwd, 'verify', ['--fast']).status, 0);
  assert.match(harness(cwd, 'pr', prArgs(cwd, BODY)).stderr, /No verify has passed/);

  assert.equal(harness(cwd, 'verify').status, 0);
  const ready = harness(cwd, 'pr', prArgs(cwd, BODY));
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stdout, /## Verification/);
  assert.match(ready.stdout, /check: PASSED/);
  assert.match(ready.stdout, /verify \(full\): PASSED/);
  assert.match(ready.stdout, new RegExp(git(cwd, 'rev-parse', 'HEAD').stdout.trim()));

  const cases = [
    [BODY.replace('- [x]', '- [ ]'), 'feat: add a thing', /1 acceptance criteria are not ticked/],
    [BODY.replace(': added one in the app, saw the row in `things`', ''), 'feat: add a thing', /"A member can add a thing" has no evidence/],
    [BODY.replace('A member can add a thing: added one in the app, saw the row in `things`', '<criterion>: <how it was checked>'), 'feat: add a thing', /has no evidence/],
    [BODY.replace('No findings.', '<!-- todo -->'), 'feat: add a thing', /"## AI review" section is empty/],
    [BODY.replaceAll('ABC-123', 'the-issue'), 'feat: add a thing', /does not name the ClickUp task ABC-123/],
    [BODY, 'Add a thing', /Title: .*not in the form/],
    [BODY.replace(/## Screenshots[\s\S]*?## AI review/, '## AI review'), 'feat: add a thing', /"## Screenshots" section lists no image/],
    [BODY.replace('thing-added.png', 'never-captured.png'), 'feat: add a thing', /not in this checkout: test-results\/screenshots\/ABC-123\/never-captured\.png/],
  ];
  const blastCases = [
    [BODY.replace(/## Blast radius\n\n.*\n\n/, ''), /needs a "## Blast radius" section/],
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1<!-- the one fact -->\n'), /"## Blast radius" section is empty/],
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1Safe because: <the one fact> — <how>\n'), /needs a "Safe because: /],
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1It touches the things table.\n'), /needs a "Safe because: /],
    // The fact is on the label's own line: an empty label doesn't borrow the next line.
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1Safe because:\n\n- Risk: the export job reads this column and breaks\n'), /needs a "Safe because: /],
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1None:\nnothing was checked at all\n'), /needs a "Safe because: /],
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1Safe because: <the one fact> — unproven\n'), /needs a "Safe because: /],
    [BODY.replace(/(## Blast radius\n\n).*\n/, '$1Safe because: .........\n'), /needs a "Safe because: /],
    [BODY.replace('## Blast radius', '## Affected boundaries').replace(/Safe because: .*/, '<!-- what it touches -->'), /"## Affected boundaries" section is empty/],
  ];
  for (const [body, reason] of blastCases) {
    const result = harness(cwd, 'pr', prArgs(cwd, body));
    assert.equal(result.status, 1, `should refuse (${reason}):\n${body}`);
    assert.match(result.stderr, reason);
  }
  for (const answer of ['None: a copy change on one page', 'None — a copy change on one page', '**Safe because:** the column is nullable — unproven', '- Safe because: nothing reads the column yet — `rg note` finds only the form']) {
    const passed = harness(cwd, 'pr', prArgs(cwd, BODY.replace(/(## Blast radius\n\n).*\n/, `$1${answer}\n`)));
    assert.equal(passed.status, 0, `${answer}\n${passed.stderr}`);
  }
  // A fact with no proof, or one marked unproven, passes with a note naming what is missing.
  const noProof = harness(cwd, 'pr', prArgs(cwd, BODY.replace(/(## Blast radius\n\n).*\n/, '$1Safe because: nothing reads the column yet\n')));
  assert.equal(noProof.status, 0, noProof.stderr);
  assert.match(noProof.stderr, /Note: The "Safe because" line gives no proof/);
  const unproven = harness(cwd, 'pr', prArgs(cwd, BODY.replace(/(## Blast radius\n\n).*\n/, '$1Safe because: nothing reads the column yet — unproven\n')));
  assert.match(unproven.stderr, /Note: The blast radius is unproven/);
  assert.doesNotMatch(harness(cwd, 'pr', prArgs(cwd, BODY)).stderr, /Note:/);
  // CRLF bodies, as a Windows editor saves them.
  assert.equal(harness(cwd, 'pr', prArgs(cwd, BODY.replaceAll('\n', '\r\n'))).status, 0);
  // A template from before 0.5.0: the old heading passes on any answer, "None" included, as
  // its comment said, with a note to rename it.
  for (const answer of ['The things table.', 'None']) {
    const legacy = harness(cwd, 'pr', prArgs(cwd, BODY.replace('## Blast radius', '## Affected boundaries').replace(/Safe because: .*/, answer)));
    assert.equal(legacy.status, 0, `${answer}\n${legacy.stderr}`);
    assert.match(legacy.stderr, /Note: .*"## Affected boundaries".*"## Blast radius"/);
  }
  const unseen = BODY.replace(/- `test-results.*\n/, 'Not applicable: only the API route changed\n');
  assert.equal(harness(cwd, 'pr', prArgs(cwd, unseen)).status, 0, 'a change nobody can see says so');
  for (const [body, title, reason] of cases) {
    const result = harness(cwd, 'pr', prArgs(cwd, body, title));
    assert.equal(result.status, 1, `should refuse (${reason}):\n${body}`);
    assert.match(result.stderr, reason);
  }
  assert.match(harness(cwd, 'pr', [...prArgs(cwd, BODY), '--base', 'main']).stderr, /targets development, not main/);

  // An edit after the pass means the pass no longer covers the tree.
  writeFileSync(join(cwd, 'a.txt'), 'two');
  assert.equal(harness(cwd, 'pr', prArgs(cwd, BODY)).status, 1);
});

test('CI checks the branch, the title, the base and a lowered baseline', () => {
  const cwd = project();
  const check = (env) => harness(cwd, 'check-pr', [], { env: { ...process.env, ...env } });
  const good = { PR_TITLE: 'feat: add a thing', PR_HEAD_REF: BRANCH, PR_BASE_REF: 'development' };
  assert.equal(check(good).status, 0, check(good).stderr);
  assert.match(check({ ...good, PR_TITLE: 'Add a thing' }).stderr, /Title: /);
  assert.match(check({ ...good, PR_HEAD_REF: 'quick-fix' }).stderr, /does not follow the pattern/);
  assert.match(check({ ...good, PR_BASE_REF: 'main' }).stderr, /targets development, not main/);
  // A promotion carries commits that were already checked.
  assert.equal(check({ PR_TITLE: 'Release 1.2', PR_HEAD_REF: 'development', PR_BASE_REF: 'staging' }).status, 0);

  // The screenshot exemptions only get shorter, against the base branch's list.
  git(cwd, 'update-ref', 'refs/remotes/origin/development', 'refs/heads/development');
  writeJson(cwd, 'harness.baseline.json', { screenshotExempt: ['e2e/new.spec.ts'], drops: [] });
  const added = check(good);
  assert.equal(added.status, 1);
  assert.match(added.stderr, /exempts more Playwright specs from screenshots than on development: e2e\/new\.spec\.ts/);
});

test('pr --update replaces the Verification section with the new proof', () => {
  const cwd = project();
  const remote = mkdtempSync(join(tmpdir(), 'harness-remote-'));
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, 'feat: add a thing').status, 0);
  assert.equal(git(cwd, 'push', '-q', '-u', 'origin', BRANCH).status, 0);

  const head = git(cwd, 'rev-parse', 'HEAD').stdout.trim();
  const view = (headRefName, headRefOid = head) => JSON.stringify({ body: 'Closes ABC-123\n\n## What changed and why\n\nA thing.\n\n## Verification\n\nold proof\n', headRefName, headRefOid });
  const other = ghStub(view('feature/ABC-9-someone-else'));
  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0);
  const wrong = harness(cwd, 'pr', ['--update', '12'], { env: other.env });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /#12 is the pull request for feature\/ABC-9-someone-else, not feature\/ABC-123-add-thing/);
  assert.doesNotMatch(other.calls(), /pr edit/);
  writeFileSync(join(cwd, 'a.txt'), 'two');
  assert.equal(commitAll(cwd, 'fix: two').status, 0);
  assert.equal(git(cwd, 'push', '-q', 'origin', BRANCH).status, 0);
  const gh = ghStub(view(BRANCH, git(cwd, 'rev-parse', 'HEAD').stdout.trim()));
  const unverified = harness(cwd, 'pr', ['--update', '12'], { env: gh.env });
  assert.equal(unverified.status, 1);
  assert.match(unverified.stderr, /No verify has passed/);

  assert.equal(harness(cwd, 'verify', ['--changed']).status, 0);
  const updated = harness(cwd, 'pr', ['--update', '12'], { env: gh.env });
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(gh.calls(), /pr view 12 --json body,headRefName,headRefOid/);
  assert.match(gh.calls(), /pr edit 12 --body-file/);
  const body = readFileSync(join(gh.dir, 'last-body.md'), 'utf8');
  assert.equal(body.match(/^## Verification$/gm).length, 1);
  assert.doesNotMatch(body, /old proof/);
  assert.match(body, /^A thing\.$/m);
  assert.match(body, new RegExp(git(cwd, 'rev-parse', 'HEAD').stdout.trim()));
});

test('the Bash guard: the routes the review found', () => {
  const cwd = project();
  const refused = [
    ['git config --unset-a core.hooksPath', /core\.hooksPath/],
    ['git config --remove-sec core', /core\.hooksPath/],
    ['git config --edit', /core\.hooksPath/],
    ['echo x >& harness.baseline.json', /harness\.baseline\.json is written by/],
    ["sed --in-place=.bak 's/a/b/' harness.baseline.json", /harness\.baseline\.json is written by/],
    ['cp -t .githooks evil', /\.githooks/],
    ['LEFTHOOK=0 git commit -m x', /LEFTHOOK/],
    ['LEFTHOOK_EXCLUDE=verify git commit -m x', /LEFTHOOK/],
    ['pnpm exec lefthook uninstall', /lefthook/],
  ];
  for (const [command, reason] of refused) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 2, `should refuse: ${command}`);
    assert.match(result.stderr, reason, command);
  }
  const allowed = [
    'git commit -am "docs: --no-verify is refused"',
    "perl -Mstrict -ne 'print' .githooks/pre-commit",
    'rm -rf node_modules/.cache/harness/last-run',
    'git config core.hooksPath --show-origin',
    'echo x >&2',
    'pnpm exec lefthook run pre-commit',
  ];
  for (const command of allowed) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 0, `should allow: ${command}\n${result.stderr}`);
  }
});
