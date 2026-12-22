// The opt-in checks that hold a branch to its feature recipes, its changelog entry and its
// pull request's test steps: featureMap.require, changelog.file and pr.requireTestSteps.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BRANCH, commitAll, git, harness, project, readJson, scratch, writeJson } from './support.mjs';

const FEATURES = '.claude/skills/verify-app/features';
const PAGE = 'src/app/sign-in/page.tsx';

function write(cwd, path, text) {
  mkdirSync(join(cwd, path, '..'), { recursive: true });
  writeFileSync(join(cwd, path), text);
}

function configure(cwd, change) {
  const config = readJson(cwd, 'harness.config.json');
  change(config);
  writeJson(cwd, 'harness.config.json', config);
}

// Moves the base branch to HEAD, so what follows is this branch's change.
function newBase(cwd, message) {
  assert.equal(commitAll(cwd, message).status, 0);
  git(cwd, 'branch', '-f', 'development', 'HEAD');
}

const recipe = (extra = '') =>
  `# Sign in\n\nA member signs in.\n\n## How to get to it (user's view)\n\n\`/sign-in\` (\`${PAGE}\`).\n\n## Driving it\n\nFill in the form.${extra}\n\n## What proves it worked\n\nHome shows the member's name.\n`;

// A project with one recipe naming one page, and featureMap.require as given, on the base.
function withRecipes({ require = true } = {}) {
  const cwd = project();
  write(cwd, `${FEATURES}/README.md`, '# Feature map\n\n## Features\n\n- [Sign in](sign-in.md): signing in\n');
  write(cwd, `${FEATURES}/sign-in.md`, recipe());
  write(cwd, PAGE, 'export default function Page() { return null; }\n');
  configure(cwd, (config) => {
    config.featureMap = { require, screens: ['src/app/**/page.tsx'] };
  });
  newBase(cwd, 'chore: the sign-in recipe');
  return cwd;
}

test('featureMap.require fails a feat branch that changes a file a recipe names but not the recipe', () => {
  const cwd = withRecipes();
  write(cwd, PAGE, 'export default function Page() { return "hi"; }\n');
  assert.equal(commitAll(cwd, 'feat(auth): greet the member').status, 0);
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /feature recipes: FAILED\n {2}\.claude\/skills\/verify-app\/features\/sign-in\.md names `src\/app\/sign-in\/page\.tsx`, which this branch changed, but the recipe is unchanged, and this branch has feat or fix commits\. Drive it again in the running app \(the verify-app skill\), then update its "## Driving it" steps or "## What proves it worked" to what you saw\./);

  // Driven again and updated: it passes, and so does the full gate.
  write(cwd, `${FEATURES}/sign-in.md`, recipe(' The button now says "hi".'));
  const updated = harness(cwd, 'verify', ['--changed']);
  assert.equal(updated.status, 0, updated.stdout + updated.stderr);
  assert.match(updated.stdout, /feature recipes: PASSED/);
  assert.equal(harness(cwd, 'verify').status, 0);
});

test('featureMap.require: a refactor-only branch need not touch the recipe', () => {
  const cwd = withRecipes();
  write(cwd, PAGE, 'export default function Page() { return "hi"; }\n');
  assert.equal(commitAll(cwd, 'refactor(auth): tidy the page').status, 0);
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /feature recipes: PASSED/);
});

test('featureMap.ignore: a changed file it matches never asks for a recipe edit', () => {
  const cwd = withRecipes();
  write(cwd, `${FEATURES}/sign-in.md`, recipe(' `test/sign-in.test.ts` covers the form.'));
  write(cwd, 'test/sign-in.test.ts', "import { test } from 'node:test';\ntest('signs in', () => {});\n");
  configure(cwd, (config) => {
    config.featureMap.ignore = ['**/*.test.ts', 'test/**'];
  });
  newBase(cwd, 'chore: name the test and ignore tests');
  write(cwd, 'test/sign-in.test.ts', "import { test } from 'node:test';\ntest('signs in', () => {});\ntest('signs out', () => {});\n");
  assert.equal(commitAll(cwd, 'feat(auth): sign out').status, 0);
  const ignored = harness(cwd, 'verify', ['--changed']);
  assert.equal(ignored.status, 0, ignored.stdout + ignored.stderr);
  assert.match(ignored.stdout, /feature recipes: PASSED/);

  // A named file outside ignore still asks for the edit.
  write(cwd, PAGE, 'export default function Page() { return "bye"; }\n');
  assert.equal(commitAll(cwd, 'feat(auth): say bye').status, 0);
  const named = harness(cwd, 'verify', ['--changed']);
  assert.equal(named.status, 1, named.stdout);
  assert.match(named.stderr, /sign-in\.md names `src\/app\/sign-in\/page\.tsx`, which this branch changed/);
  assert.doesNotMatch(named.stderr, /test\/sign-in\.test\.ts`, which/);
});

test('featureMap.require fails a new screen no recipe names, and passes once one does', () => {
  const cwd = withRecipes();
  write(cwd, 'src/app/alerts/page.tsx', 'export default function Page() { return null; }\n');
  write(cwd, 'src/app/alerts/list.tsx', 'export const List = () => null;\n');
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /`src\/app\/alerts\/page\.tsx` is a new screen \(featureMap\.screens\) that no recipe names\. Add a recipe for it in \.claude\/skills\/verify-app\/features and list it in README\.md under "## Features", or extend the recipe of the feature it belongs to/);
  assert.doesNotMatch(result.stderr, /list\.tsx/, 'only files matching screens count');

  write(cwd, `${FEATURES}/sign-in.md`, recipe(' Then the bell opens `src/app/alerts/page.tsx`.'));
  const named = harness(cwd, 'verify', ['--changed']);
  assert.equal(named.status, 0, named.stdout + named.stderr);
});

test('featureMap.require: a deleted named file fails until the recipe stops naming it', () => {
  const cwd = withRecipes();
  rmSync(join(cwd, PAGE));
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 1);
  // The map check names it first: the recipe points at a file that is gone.
  assert.match(result.stderr, /sign-in\.md names `src\/app\/sign-in\/page\.tsx`, which does not exist/);
});

test('featureMap.require off keeps the note; a docs-only branch and one with no base pass', () => {
  const cwd = withRecipes({ require: false });
  write(cwd, PAGE, 'export default function Page() { return "hi"; }\n');
  const off = harness(cwd, 'verify', ['--changed']);
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.match(off.stdout, /note: this branch changed files these recipes in [^:]+name; drive them again/);
  assert.doesNotMatch(off.stdout, /feature recipes/);

  // On, with only docs changed.
  git(cwd, 'checkout', '--', PAGE);
  configure(cwd, (config) => {
    config.featureMap.require = true;
  });
  newBase(cwd, 'chore: require recipes');
  write(cwd, 'docs/notes.md', '# Notes\n');
  const docs = harness(cwd, 'verify', ['--changed']);
  assert.equal(docs.status, 0, docs.stdout + docs.stderr);
  assert.match(docs.stdout, /feature recipes: PASSED \(only docs changed\)/);

  // With no base, nothing to compare with: it says so and passes.
  rmSync(join(cwd, 'docs'), { recursive: true });
  write(cwd, PAGE, 'export default function Page() { return "hi"; }\n');
  git(cwd, 'branch', '-D', 'development');
  const noBase = harness(cwd, 'verify', ['--changed']);
  assert.equal(noBase.status, 0, noBase.stdout + noBase.stderr);
  assert.match(noBase.stdout, /feature recipes: skipped \(no base branch to compare with\)/);
});

// --- the changelog ---------------------------------------------------------------------------

const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\n### Added\n\n- Members can sign in (ABC-1)\n';

function withChangelog({ file = 'CHANGELOG.md', content = CHANGELOG } = {}) {
  const cwd = project();
  if (content !== null) writeFileSync(join(cwd, 'CHANGELOG.md'), content);
  configure(cwd, (config) => {
    config.changelog = { file };
  });
  newBase(cwd, 'chore: the changelog');
  return cwd;
}

const entry = (line) => CHANGELOG.replace('## [Unreleased]\n', `## [Unreleased]\n\n### Fixed\n\n${line}\n`);

test('changelog: a feat or fix branch with no entry under [Unreleased] fails, showing the format', () => {
  const cwd = withChangelog();
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, 'fix(dates): show the member their own date').status, 0);
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /changelog: FAILED\nCHANGELOG\.md has no new line under "## \[Unreleased\]", and this branch has feat or fix commits \("fix\(dates\): show the member their own date"\)\./);
  assert.match(result.stderr, /in "### Added" for a feat or "### Fixed" for a fix, ending with the issue id:\n\n {2}## \[Unreleased\]\n\n {2}### Fixed\n\n {2}- Members in Perth see their own date \(ABC-123\)/);

  // A heading on its own is not an entry; an entry without the issue id is refused.
  writeFileSync(join(cwd, 'CHANGELOG.md'), CHANGELOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n'));
  assert.match(harness(cwd, 'verify', ['--changed']).stderr, /has no new line under "## \[Unreleased\]"/);
  writeFileSync(join(cwd, 'CHANGELOG.md'), entry('- Members see their own date (ABC-1234)'));
  const unnamed = harness(cwd, 'verify', ['--changed']);
  assert.equal(unnamed.status, 1);
  assert.match(unnamed.stderr, /The lines this branch added under "## \[Unreleased\]" in CHANGELOG\.md do not name its issue ABC-123\. End the entry with "\(ABC-123\)"/);
  // A line added under a released version does not count.
  writeFileSync(join(cwd, 'CHANGELOG.md'), `${CHANGELOG}- Members see their own date (ABC-123)\n`);
  assert.match(harness(cwd, 'verify', ['--changed']).stderr, /has no new line under "## \[Unreleased\]"/);

  writeFileSync(join(cwd, 'CHANGELOG.md'), entry('- Members in Perth see their own date (ABC-123)'));
  const passed = harness(cwd, 'verify', ['--changed']);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /changelog: PASSED \(1 new entry under \[Unreleased\]\)/);
});

test('changelog: a breaking feat with a scope counts; only chores need no entry', () => {
  const cwd = withChangelog();
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, 'chore: tidy').status, 0);
  const chores = harness(cwd, 'verify', ['--changed']);
  assert.equal(chores.status, 0, chores.stdout + chores.stderr);
  assert.match(chores.stdout, /changelog: PASSED \(no feat or fix commit on this branch\)/);

  writeFileSync(join(cwd, 'a.txt'), 'two');
  assert.equal(commitAll(cwd, 'feat(auth)!: sign in with a passkey\n\nBREAKING CHANGE: passwords go.').status, 0);
  assert.match(harness(cwd, 'verify', ['--changed']).stderr, /feat or fix commits \("feat\(auth\)!: sign in with a passkey"\)/);
});

test('changelog: in CI the issue comes from GITHUB_HEAD_REF on a detached checkout', () => {
  const cwd = withChangelog();
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, 'feat: add a thing').status, 0);
  writeFileSync(join(cwd, 'CHANGELOG.md'), entry('- Members can add a thing'));
  assert.equal(commitAll(cwd, 'docs: the changelog entry').status, 0);
  git(cwd, 'switch', '-q', '--detach');
  const ci = harness(cwd, 'verify', ['--check'], { env: { ...process.env, GITHUB_HEAD_REF: BRANCH } });
  assert.equal(ci.status, 1, ci.stdout);
  assert.match(ci.stderr, /do not name its issue ABC-123/);
});

test('changelog: off by default, a missing file fails when on, and no base passes', () => {
  const off = withChangelog({ file: null, content: null });
  writeFileSync(join(off, 'a.txt'), 'one');
  assert.equal(commitAll(off, 'feat: add a thing').status, 0);
  const result = harness(off, 'verify', ['--changed']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /changelog/);

  const missing = withChangelog({ content: null });
  const refused = harness(missing, 'verify', ['--changed']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /changelog: FAILED\nCHANGELOG\.md does not exist, and changelog\.file in harness\.config\.json turns the changelog check on\. Create it with a "# Changelog" title and a "## \[Unreleased\]" section/);

  const noBase = withChangelog();
  writeFileSync(join(noBase, 'a.txt'), 'one');
  assert.equal(commitAll(noBase, 'feat: add a thing').status, 0);
  git(noBase, 'branch', '-D', 'development');
  const passed = harness(noBase, 'verify', ['--changed']);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /changelog: skipped \(no base branch to compare with\)/);
});

// --- the pull request's test steps -----------------------------------------------------------

const BODY = `Closes ABC-123

## Acceptance criteria

- [x] A thing exists — added one, saw a.txt hold "one"

## Test steps

1. Start the app and sign in as Aroha (sign-in.md).
2. Add a thing from Home: it shows in the list.

## Screenshots

Not applicable: no page

## Blast radius

None: a new file nothing reads yet

## AI review

No findings.
`;

// A pushed, verified branch whose one commit has the given first line, with test steps
// required as given.
function readyForPr(header, { require = true } = {}) {
  const cwd = project();
  const remote = scratch('harness-remote-');
  git(remote, 'init', '-q', '--bare');
  git(cwd, 'remote', 'add', 'origin', remote);
  configure(cwd, (config) => {
    config.pr = { requireTestSteps: require };
  });
  newBase(cwd, 'chore: require test steps');
  git(cwd, 'push', '-q', 'origin', 'development');
  write(cwd, `${FEATURES}/README.md`, '# Feature map\n\n## Features\n\n- [Sign in](sign-in.md): signing in\n');
  write(cwd, `${FEATURES}/sign-in.md`, recipe().replace(` (\`${PAGE}\`)`, ''));
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(commitAll(cwd, header).status, 0);
  assert.equal(git(cwd, 'push', '-q', '-u', 'origin', BRANCH).status, 0);
  const verified = harness(cwd, 'verify', ['--changed']);
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
  return cwd;
}

function pr(cwd, body, title = 'feat: add a thing') {
  const file = join(scratch(), 'body.md');
  writeFileSync(file, body);
  return harness(cwd, 'pr', ['--title', title, '--body-file', file, '--dry-run']);
}

const withoutSteps = BODY.replace(/## Test steps\n\n[\s\S]*?\n\n(?=## Screenshots)/, '');

test('pr.requireTestSteps refuses a feat or fix branch without numbered test steps, naming its recipes', () => {
  const cwd = readyForPr('feat: add a thing');
  const passed = pr(cwd, BODY);
  assert.equal(passed.status, 0, passed.stderr);

  for (const body of [withoutSteps, BODY.replace(/1\. Start[\s\S]*?list\.\n/, '1. <step>\n'), BODY.replace(/1\. Start[\s\S]*?list\.\n/, '- Start the app and look.\n')]) {
    const refused = pr(cwd, body);
    assert.equal(refused.status, 1, body);
    assert.match(refused.stderr, /The body needs a "## Test steps" section with numbered steps a person can follow in the running app to see this change work \("1\. Sign in as …", "2\. …"\), because this branch has feat or fix commits\. Name the feature recipe\(s\) this branch changed: sign-in\.md, and follow their steps\./);
  }
});

test('pr.requireTestSteps: off, a branch with no feat or fix, and no base branch need no steps', () => {
  assert.equal(pr(readyForPr('feat: add a thing', { require: false }), withoutSteps).status, 0);
  assert.equal(pr(readyForPr('refactor: move a thing'), withoutSteps, 'refactor: move a thing').status, 0);

  const cwd = readyForPr('fix: mend a thing');
  assert.equal(pr(cwd, withoutSteps, 'fix: mend a thing').status, 1);
  git(cwd, 'branch', '-D', 'development');
  git(cwd, 'update-ref', '-d', 'refs/remotes/origin/development');
  const noBase = pr(cwd, withoutSteps, 'fix: mend a thing');
  assert.doesNotMatch(noBase.stderr, /Test steps/);
});

// --- reuse: the checks a commit or a docs edit can turn on the same code ---------------------

// As a developer's machine: verify never reuses a pass in CI.
const reuse = (cwd) => {
  const { CI, ...env } = process.env;
  return harness(cwd, 'verify', ['--changed', '--reuse'], { env });
};

test('--reuse still wants the changelog entry a feat commit made necessary after the pass', () => {
  const cwd = withChangelog();
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(reuse(cwd).status, 0);
  assert.match(reuse(cwd).stdout, /reused: this exact tree passed/);
  assert.equal(commitAll(cwd, 'feat: add a thing').status, 0);
  const result = reuse(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /changelog: FAILED\nCHANGELOG\.md has no new line/);
});

test('--reuse still checks a recipe written after the pass', () => {
  const cwd = withRecipes({ require: false });
  writeFileSync(join(cwd, 'a.txt'), 'one');
  assert.equal(reuse(cwd).status, 0);
  write(cwd, `${FEATURES}/sign-in.md`, recipe(' See `src/app/gone/page.tsx`.'));
  const broken = reuse(cwd);
  assert.equal(broken.status, 1, broken.stdout);
  assert.match(broken.stderr, /feature map: FAILED\n.*names `src\/app\/gone\/page\.tsx`, which does not exist/);

  write(cwd, `${FEATURES}/sign-in.md`, recipe(' Then press Enter.'));
  const sound = reuse(cwd);
  assert.equal(sound.status, 0, sound.stderr);
  assert.match(sound.stdout, /reused: this exact tree passed/);
  assert.doesNotMatch(sound.stdout, /--- check/);
});

test('--reuse still wants a spec change once the commit that waived it is reworded', () => {
  const cwd = project();
  configure(cwd, (config) => {
    config.e2e = { ...config.e2e, requireSpecUpdate: true, appPaths: ['src/**'] };
  });
  newBase(cwd, 'chore: specs follow the app');
  write(cwd, PAGE, 'export default function Page() { return null; }\n');
  assert.equal(commitAll(cwd, 'refactor: move the page\n\nE2E-Not-Needed: nobody can see it').status, 0);
  const waived = reuse(cwd);
  assert.equal(waived.status, 0, waived.stderr);
  assert.match(waived.stdout, /e2e spec update: PASSED \(waived: /);
  assert.equal(git(cwd, 'commit', '--amend', '-q', '-m', 'refactor: move the page').status, 0);
  const result = reuse(cwd);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /e2e spec update: FAILED\n {2}src\/app\/sign-in\/page\.tsx/);
});
