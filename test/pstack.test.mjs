// The checks behind the skills adapted from pstack: the feature map in verify, the
// blast-radius map, and the evidence report the correct skill starts from.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitAll, git, harness, project, readJson, scratch, writeJson } from './support.mjs';

const FEATURES = '.claude/skills/verify-app/features';

function recipe(name, { spec = `e2e/${name}.spec.ts`, draft = false, drop } = {}) {
  const sections = {
    reach: `## How to get to it (user's view)\n\nThe ${name} link on Home.\n`,
    drive: `## Driving it\n\nWith the app started as \`../app.md\` says, \`${spec}\` drives it.\n`,
    proof: `## What proves it worked\n\nThe row in \`things\`.\n`,
  };
  if (drop) delete sections[drop];
  return `# ${name}\n\n${draft ? 'Draft: not driven end to end yet.\n\n' : ''}A member does ${name} from a draft card.\n\n${Object.values(sections).join('\n')}`;
}

function withMap(cwd, recipes, index = recipes.map((name) => name)) {
  mkdirSync(join(cwd, FEATURES), { recursive: true });
  mkdirSync(join(cwd, 'e2e'), { recursive: true });
  const lines = index.map((name) => `- [${name}](${name}.md): ${name}`).join('\n');
  writeFileSync(join(cwd, FEATURES, 'README.md'), `# Feature map\n\n## Features\n\n<!-- - [Example](example.md): ignored -->\n${lines}\n\n## A recipe's outline\n\n\`\`\`markdown\n# <Feature>\n\`\`\`\n`);
  for (const [name, options] of Object.entries(recipes)) {
    writeFileSync(join(cwd, FEATURES, `${name}.md`), recipe(name, options));
    writeFileSync(join(cwd, 'e2e', `${name}.spec.ts`), "// harness-allow-no-screenshot: a stand-in\nimport { test } from '@playwright/test';\ntest('x', () => {});\n");
  }
}

// --- the feature map -------------------------------------------------------------------------

test('verify passes a complete, indexed feature map and counts its drafts', () => {
  const cwd = project();
  withMap(cwd, { 'sign-in': {}, alerts: { draft: true } }, ['sign-in', 'alerts']);
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /feature map: PASSED \(2 recipes, 1 still drafts\)/);
});

test('verify refuses a recipe the index does not list, and an index line with no recipe', () => {
  const cwd = project();
  withMap(cwd, { 'sign-in': {}, alerts: {} }, ['sign-in', 'gone']);
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /alerts\.md is not in the index/);
  assert.match(result.stderr, /links gone\.md, which does not exist/);
});

test('verify refuses a recipe without a required section, and one naming a file that moved', () => {
  const cwd = project();
  withMap(cwd, { 'sign-in': { drop: 'proof' }, alerts: { spec: 'e2e/old-alerts.spec.ts:12' } }, ['sign-in', 'alerts']);
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /sign-in\.md has no "## What proves it worked" section/);
  assert.match(result.stderr, /alerts\.md names `e2e\/old-alerts\.spec\.ts`, which does not exist/);
  // `../app.md` is relative to the recipe, and init wrote it.
  assert.doesNotMatch(result.stderr, /app\.md/);
});

test('a recipe naming a file this branch changed gets a note; checks.featureMap false turns it off', () => {
  const cwd = project();
  withMap(cwd, { 'sign-in': {} }, ['sign-in']);
  commitAll(cwd, 'test: the map');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  writeFileSync(join(cwd, 'e2e/sign-in.spec.ts'), "// harness-allow-no-screenshot: a stand-in\nimport { test } from '@playwright/test';\ntest('y', () => {});\n");
  const changed = harness(cwd, 'verify', ['--changed']);
  assert.equal(changed.status, 0, changed.stdout + changed.stderr);
  assert.match(changed.stdout, /note: this branch changed files these recipes in [^:]+name; drive them again, or check they still hold: sign-in\.md \(e2e\/sign-in\.spec\.ts\)/);
  // A change to the skill's own files (app.md, a recipe) is upkeep, not a change to the feature.
  writeFileSync(join(cwd, '.claude/skills/verify-app/app.md'), '# App\n');
  writeFileSync(join(cwd, FEATURES, 'sign-in.md'), recipe('sign-in').replace('drives it.', 'drives it. See `../app.md`.'));
  git(cwd, 'checkout', '--', 'e2e/sign-in.spec.ts');
  assert.doesNotMatch(harness(cwd, 'verify', ['--changed']).stdout, /recipes in/);

  rmSync(join(cwd, FEATURES, 'README.md'));
  assert.equal(harness(cwd, 'verify').status, 1);
  const config = readJson(cwd, 'harness.config.json');
  config.checks = { ...config.checks, featureMap: false };
  writeJson(cwd, 'harness.config.json', config);
  const off = harness(cwd, 'verify');
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.doesNotMatch(off.stdout, /feature map/);
});

test('the map init creates holds no recipe and passes', () => {
  const cwd = project();
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /feature map: PASSED \(0 recipes\)/);
});

// --- blast-radius ----------------------------------------------------------------------------

test('blast-radius lists removed exports, routes and env vars, and who still uses them here and next door', () => {
  const web = scratch('harness-web-');
  git(web, 'init', '-q');
  writeFileSync(join(web, 'client.ts'), "export const load = () => fetch('/drafts/' + id);\n");
  const cwd = project();
  mkdirSync(join(cwd, 'src/routes'), { recursive: true });
  mkdirSync(join(cwd, 'migrations'), { recursive: true });
  writeFileSync(join(cwd, 'src/money.ts'), 'export function formatCents(n: number) {\n  return `$${n / 100}`;\n}\nexport const RATE = 1;\n');
  writeFileSync(join(cwd, 'src/use.ts'), "import { formatCents } from './money';\nformatCents(1);\n");
  writeFileSync(join(cwd, 'src/routes/drafts.ts'), "app.get('/drafts/:id', handler);\nconst mode = process.env.APP_MODE;\n");
  const config = readJson(cwd, 'harness.config.json');
  config.related = [{ name: 'web', path: web }, { name: 'gone', path: '../no-such-repo' }];
  writeJson(cwd, 'harness.config.json', config);
  commitAll(cwd, 'feat: money');
  git(cwd, 'branch', '-f', 'development', 'HEAD');

  writeFileSync(join(cwd, 'src/money.ts'), 'export const RATE = 2;\n');
  writeFileSync(join(cwd, 'src/routes/drafts.ts'), "app.get('/v2/drafts/:id', handler);\nconst key = process.env.PAYMENTS_KEY;\n");
  writeFileSync(join(cwd, 'src/use.ts'), "import { formatCents } from './money';\nformatCents(1);\nif (process.env.APP_MODE) {}\n");
  writeFileSync(join(cwd, 'migrations/002_drop_note.sql'), 'alter table things drop column note;\n');

  const result = harness(cwd, 'blast-radius');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /removed formatCents in src\/money\.ts: src\/use\.ts/);
  assert.match(result.stdout, /changed RATE in src\/money\.ts/);
  assert.match(result.stdout, /removed GET \/drafts\/:id in src\/routes\/drafts\.ts: web:client\.ts/);
  assert.match(result.stdout, /new PAYMENTS_KEY: src\/routes\/drafts\.ts/);
  assert.match(result.stdout, /Stored data[^\n]*\n\s+migrations\/002_drop_note\.sql/);
  assert.match(result.stdout, /not searched: .*no-such-repo/);
  // APP_MODE was read before the branch and still is: every environment already sets it.
  assert.doesNotMatch(result.stdout, /APP_MODE/);

  const json = JSON.parse(harness(cwd, 'blast-radius', ['--json']).stdout);
  assert.deepEqual(json.exports.map((item) => `${item.kind} ${item.name}`).sort(), ['changed RATE', 'removed formatCents']);
});

test('blast-radius with nothing structural says what is left to read', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'notes.txt'), 'hello\n');
  const result = harness(cwd, 'blast-radius');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No removed or changed export/);
  assert.match(result.stdout, /searched: this repository only/);
});

// --- report ----------------------------------------------------------------------------------

test('report lists reverts, files fixed twice and the rules only a reviewer enforces', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'src'));
  for (const [i, message] of ['fix(api): trim the email', 'fix: trim the email again'].entries()) {
    writeFileSync(join(cwd, 'src/email.ts'), `export const v = ${i};\n`);
    commitAll(cwd, message);
  }
  git(cwd, 'revert', '--no-edit', 'HEAD');
  mkdirSync(join(cwd, 'docs/standards'), { recursive: true });
  writeFileSync(join(cwd, 'docs/standards/api.md'), '# API\n\n| `[review]` | a reviewer |\nThe `[review]` tag marks what no tool checks.\n- Validate every body with zod `[lint]`\n- Name handlers after the route `[review]`\n');
  writeFileSync(join(cwd, 'AGENTS.md'), `${'# Agents\n\n'}## Rules and what enforces them\n\n| Rule | Enforced by |\n|---|---|\n| Call the API through api() | lint: noRestrictedImports |\n| Never log a member's email | review |\n\n## Next\n`);
  const result = harness(cwd, 'report', ['--days', '5']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Reverts and fix-ups[^\n]*\n(.*\n)*\s+\w+ {2}Revert "fix: trim the email again"/);
  assert.match(result.stdout, /fix: trim the email again/);
  assert.match(result.stdout, /Files fixed more than once[^\n]*\n\s+2 {2}src\/email\.ts/);
  assert.match(result.stdout, /nothing enforcing them:\n\s+- Never log a member's email/);
  assert.doesNotMatch(result.stdout, /- Call the API through api\(\)/);
  assert.match(result.stdout, /docs\/standards\/api\.md:6 {2}Name handlers after the route/);
  const json = JSON.parse(harness(cwd, 'report', ['--json']).stdout);
  assert.equal(json.reviewTagged.length, 1);
  assert.equal(json.fixedOften[0].file, 'src/email.ts');
});
