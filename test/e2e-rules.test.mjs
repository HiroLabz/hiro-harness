// The rules that keep the e2e suite in step with the app: axe beside every screenshot,
// every route visited by a spec, and app changes that come with spec changes.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { helperPaths, mentionedPaths, pageRoute, routePattern } from '../src/lib/e2e-coverage.mjs';
import { commitAll, git, harness, hook, project, readJson, writeJson } from './support.mjs';

const SHOT = "await page.screenshot({ path: 'test-results/screenshots/CU-86abc123/x.png' });";
const AXE = "expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);";

function withE2e(cwd, e2e) {
  const config = readJson(cwd, 'harness.config.json');
  writeJson(cwd, 'harness.config.json', { ...config, e2e: { ...config.e2e, ...e2e } });
}

function spec(cwd, name, body) {
  mkdirSync(join(cwd, 'e2e'), { recursive: true });
  writeFileSync(join(cwd, 'e2e', name), body);
}

test('page routes come from the App Router folders', () => {
  assert.equal(pageRoute('web/src/app/page.tsx'), '/');
  assert.equal(pageRoute('web/src/app/(shop)/items/[id]/page.tsx'), '/items/[id]');
  assert.equal(pageRoute('app/@modal/settings/page.mdx'), '/settings');
  assert.equal(pageRoute('app/_parts/page.tsx'), null, 'a private folder is not a route');
  assert.equal(pageRoute('app/(.)photo/page.tsx'), null, 'an intercepting route is not its own page');
  assert.equal(pageRoute('node_modules/x/app/page.tsx'), null);
  assert.equal(pageRoute('web/src/app/layout.tsx'), null);
});

test('specs mention paths in strings and templates', () => {
  const source = [
    "await page.goto('/items?sort=new');",
    'await request.get(`${API_URL}/items/${id}`);',
    'await request.post("http://localhost:8000/health");',
    "const label = 'Items';",
  ].join('\n');
  assert.deepEqual(mentionedPaths(source).sort(), ['/health', '/items', '/items/~']);
  assert.ok(routePattern('/items/[id]').test('/items/~'));
  assert.ok(routePattern('/items/{item_id}').test('/items/42'));
  assert.ok(!routePattern('/items/[id]').test('/items'));
  assert.ok(routePattern('/docs/[...slug]').test('/docs/a/b'));
  assert.ok(routePattern('/shop/[[...slug]]').test('/shop'));
  assert.ok(routePattern('/').test('/'));
});

const require = createRequire(import.meta.url);
const ts = require('typescript');
const TYPESCRIPT = dirname(require.resolve('typescript/package.json'));
const call = (path) => ({ path, call: true });

test('a route helper counts where spec code calls it, and nowhere else', () => {
  const helpers = {
    'routes.items.detail': call('/items/~'), 'routes.list': call('/list'), 'routes.home': { path: '/', call: false },
    itemPath: call('/item'), 'routes.n1': call('/n1'), 'routes.n2': call('/n2'), 'routes.n3': call('/n3'), 'routes.n4': call('/n4'),
    'routes.n5': call('/n5'), 'routes.n6': call('/n6'), 'routes.n7': call('/n7'), 'routes.n8': call('/n8'), 'routes.c1': call('/c1'),
    'routes.c2': call('/c2'), 'routes.c3': call('/c3'), 'routes.c4': call('/c4'), 'routes.c5': call('/c5'), 'routes.c6': call('/c6'),
  };
  const source = [
    "import { routes, itemPath } from '@/lib/routes';",
    "test('opens routes.n1() for a user', async ({ page }) => {",
    '  // routes.n2() in a comment',
    '  const note = `see routes.n3() here`;',
    '  const fn = routes.n4;',
    '  const local = { itemPath: 1 };',
    '  if (/routes.n5()/.test(note)) return;',
    '  const el = <p>routes.n6()</p>;',
    '  const t = typeof /routes.n7()/;',
    "  const s = 'routes.n8()';",
    "  await page.goto(routes.items.detail(item.id, { tab: 'notes' }));",
    '  await page.goto(routes.home);',
    '  return /a\'b/.test(x) && page.goto(routes.c1());',
    '  i++ / 2; await page.goto(routes.c2());',
    '  <b>hi</b>; await page.goto(routes?.c3());',
    '  await request.get(`${API}//health`); await page.goto(`${routes.c4()}?tab=x`);',
    "  const glob = 'src/*'; await page.goto(routes.c5()); const end = '*/x';",
    '  await page.goto((routes.c6)());',
    '});',
  ].join('\n');
  assert.deepEqual(helperPaths(ts, source, helpers, 'e2e/x.spec.tsx').sort(), ['/', '/c1', '/c2', '/c3', '/c4', '/c5', '/c6', '/items/~']);
  assert.deepEqual(helperPaths(ts, 'routes.list;\nconst list = routes.list.name;', helpers, 'e2e/y.spec.ts'), []);
});

test('a path constant counts only where a spec reads it as a value', () => {
  const helpers = { login: { path: '/login', call: false }, HOME: { path: '/home', call: false }, SHOP: { path: '/shop', call: false } };
  const declared = [
    'async function login(page) {}',
    'class Page { login = 1; HOME() {} }',
    'const o = { login() {}, get HOME() { return 1; } };',
    'interface P { login: string; HOME(): void }',
    'type T = { login: number };',
    'enum E { login, HOME }',
    'type Q = typeof login;',
    'const el = <Form login="x" HOME />;',
    'login: for (;;) { break login; }',
    'export { login, HOME as home };',
    'const { login: renamed, HOME: other = 1 } = x;',
  ].join('\n');
  assert.deepEqual(helperPaths(ts, declared, helpers, 'e2e/x.spec.tsx'), []);
  const read = [
    'await page.goto(login);',
    'const where = { HOME };',
    'const { a = SHOP } = x;',
  ].join('\n');
  assert.deepEqual(helperPaths(ts, read, helpers, 'e2e/y.spec.tsx').sort(), ['/home', '/login', '/shop']);
});

test('a page a spec opens through a route helper counts as visited', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'app/items/[id]'), { recursive: true });
  mkdirSync(join(cwd, 'app/about'), { recursive: true });
  mkdirSync(join(cwd, 'src/lib'), { recursive: true });
  writeFileSync(join(cwd, 'app/items/[id]/page.tsx'), 'export default function Item() { return null; }\n');
  writeFileSync(join(cwd, 'app/about/page.tsx'), 'export default function About() { return null; }\n');
  writeFileSync(join(cwd, 'app/page.tsx'), 'export default function Home() { return null; }\n');
  writeFileSync(
    join(cwd, 'src/lib/routes.mjs'),
    [
      'const at = (path, query) => (query ? `${path}?${new URLSearchParams(query)}` : path);',
      'export const routes = {',
      '  home: "/",',
      '  items: { detail: (id, query) => at(`/items/${encodeURIComponent(String(id))}`, query) },',
      '  about: () => "/about",',
      '  broken: () => { throw new Error("needs a real id"); },',
      '};',
      '',
    ].join('\n'),
  );
  withE2e(cwd, { pageRoutes: true, routeHelpers: ['src/lib/routes.mjs'] });
  mkdirSync(join(cwd, 'node_modules'), { recursive: true });
  symlinkSync(TYPESCRIPT, join(cwd, 'node_modules/typescript'), 'dir');
  spec(cwd, 'item.spec.ts', `test('item', async ({ page }) => { await page.goto(routes.items.detail(item.id, { tab: 'notes' })); await page.goto(routes.home); ${SHOT} });\n`);

  const missing = harness(cwd, 'verify');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /e2e routes: FAILED\n {2}page \/about\n\n/);

  spec(cwd, 'about.spec.ts', `test('about', async ({ page }) => { await page.goto(routes.about()); ${SHOT} });\n`);
  const covered = harness(cwd, 'verify');
  assert.equal(covered.status, 0, covered.stderr);
  assert.match(covered.stdout, /e2e routes: PASSED \(3 pages, 0 API paths/);

  assert.match(missing.stderr, /A call to a route helper from e2e\.routeHelpers/);

  withE2e(cwd, { routeHelpers: ['src/lib/missing.mjs'] });
  assert.match(harness(cwd, 'verify').stderr, /e2e routes: FAILED\nThe route helpers in src\/lib\/missing\.mjs could not be read[\s\S]*e2e\.routeHelpers in harness\.config\.json/);

  writeFileSync(join(cwd, 'src/lib/bad.mjs'), 'export const routes = { a: () => "/a" ;\n');
  withE2e(cwd, { routeHelpers: ['src/lib/bad.mjs'] });
  const bad = harness(cwd, 'verify').stderr;
  assert.match(bad, /src\/lib\/bad\.mjs could not be read: SyntaxError/);
  assert.doesNotMatch(bad, /could not be read: Node\.js v/);

  withE2e(cwd, { routeHelpers: 'src/lib/routes.mjs' });
  assert.match(harness(cwd, 'verify').stderr, /e2e\.routeHelpers is a list of module paths/);
  withE2e(cwd, { routeHelpers: { routes: 'src/lib/routes.mjs' } });
  assert.match(harness(cwd, 'verify').stderr, /e2e\.routeHelpers is a list of module paths/);
});

test('a spec with a screenshot runs axe, or records why not', () => {
  const cwd = project();
  withE2e(cwd, { requireAxe: true });
  spec(cwd, 'home.spec.ts', `test('home', async ({ page }) => { await page.goto('/'); ${SHOT} });\n`);
  const missing = harness(cwd, 'verify');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /accessibility: FAILED\n {2}e2e\/home\.spec\.ts/);
  spec(cwd, 'home.spec.ts', `test('home', async ({ page }) => { await page.goto('/'); ${SHOT} ${AXE} });\n`);
  const passed = harness(cwd, 'verify');
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /accessibility: PASSED/);
  spec(cwd, 'chart.spec.ts', `// harness-allow-no-axe: a canvas chart axe cannot read\ntest('chart', async ({ page }) => { ${SHOT} });\n`);
  assert.equal(harness(cwd, 'verify').status, 0);
});

test('every page route is visited by a spec, and older gaps are exempt until covered', () => {
  const cwd = project();
  withE2e(cwd, { pageRoutes: true });
  mkdirSync(join(cwd, 'src/app/items/[id]'), { recursive: true });
  writeFileSync(join(cwd, 'src/app/page.tsx'), 'export default function Home() { return null; }\n');
  writeFileSync(join(cwd, 'src/app/items/[id]/page.tsx'), 'export default function Item() { return null; }\n');
  spec(cwd, 'home.spec.ts', `test('home', async ({ page }) => { await page.goto('/'); ${SHOT} });\n`);

  const missing = harness(cwd, 'verify');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /e2e routes: FAILED\n {2}page \/items\/\[id\]/);

  spec(cwd, 'item.spec.ts', `test('item', async ({ page }) => { await page.goto(\`/items/\${id}\`); ${SHOT} });\n`);
  const covered = harness(cwd, 'verify');
  assert.equal(covered.status, 0, covered.stderr);
  assert.match(covered.stdout, /e2e routes: PASSED \(2 pages, 0 API paths/);

  // A route listed at adoption is exempt, and leaves the list once a spec visits it.
  writeFileSync(join(cwd, 'e2e/item.spec.ts'), `test('item', async ({ page }) => { ${SHOT} });\n`);
  writeJson(cwd, 'harness.baseline.json', { ...readJson(cwd, 'harness.baseline.json'), routesExempt: ['page /items/[id]'] });
  const exempt = harness(cwd, 'verify');
  assert.equal(exempt.status, 0, exempt.stderr);
  assert.match(exempt.stdout, /1 older routes are exempt/);
  writeFileSync(join(cwd, 'e2e/item.spec.ts'), `test('item', async ({ page }) => { await page.goto('/items/1'); ${SHOT} });\n`);
  assert.equal(harness(cwd, 'verify').status, 0);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').routesExempt, []);
});

test('every API path from the OpenAPI document is called by a spec', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'openapi.mjs'), "console.log(JSON.stringify({ openapi: '3.1.0', paths: { '/health': {}, '/items/{item_id}': {} } }));\n");
  withE2e(cwd, { apiRoutesCommand: 'node openapi.mjs' });
  spec(cwd, 'api.spec.ts', "// harness-allow-no-screenshot: JSON only\ntest('health', async ({ request }) => { await request.get(`${API_URL}/health`); });\n");
  const missing = harness(cwd, 'verify');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /e2e routes: FAILED\n {2}api \/items\/\{item_id\}/);
  spec(cwd, 'items.spec.ts', "// harness-allow-no-screenshot: JSON only\ntest('item', async ({ request }) => { await request.get(`${API_URL}/items/${created.id}`); });\n");
  const covered = harness(cwd, 'verify');
  assert.equal(covered.status, 0, covered.stderr);
  assert.match(covered.stdout, /0 pages, 2 API paths/);

  withE2e(cwd, { apiRoutesCommand: 'node missing.mjs' });
  assert.match(harness(cwd, 'verify').stderr, /e2e routes: FAILED\n`node missing\.mjs` exited/);
});

test('a branch that changes app code changes a spec, unless a person waived it', () => {
  const cwd = project();
  withE2e(cwd, { requireSpecUpdate: true, appPaths: ['src/**'] });
  spec(cwd, 'home.spec.ts', `test('home', async ({ page }) => { ${SHOT} });\n`);
  commitAll(cwd, 'test: add the home spec');
  git(cwd, 'switch', '-q', 'development');
  git(cwd, 'merge', '-q', '--ff-only', 'feature/ABC-123-add-thing');
  git(cwd, 'switch', '-q', '-c', 'feature/CU-86abc123-change-home');

  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/home.tsx'), 'export const title = "Home";\n');
  const alone = harness(cwd, 'verify', ['--changed']);
  assert.equal(alone.status, 1);
  assert.match(alone.stderr, /e2e spec update: FAILED\n {2}src\/home\.tsx/);
  assert.match(alone.stderr, /E2E-Not-Needed: <reason>/);

  writeFileSync(join(cwd, 'e2e/home.spec.ts'), `test('home shows its title', async ({ page }) => { ${SHOT} });\n`);
  const withSpec = harness(cwd, 'verify', ['--changed']);
  assert.equal(withSpec.status, 0, withSpec.stderr);
  assert.match(withSpec.stdout, /e2e spec update: PASSED \(app changes come with spec changes\)/);

  git(cwd, 'checkout', '-q', '--', 'e2e/home.spec.ts');
  commitAll(cwd, 'refactor(home): name the title\n\nE2E-Not-Needed: the title moved to a constant; nothing a user sees changed');
  const waived = harness(cwd, 'verify', ['--changed']);
  assert.equal(waived.status, 0, waived.stderr);
  assert.match(waived.stdout, /waived: E2E-Not-Needed: the title moved/);
});

test('the agent cannot write the waiver into a commit', () => {
  const cwd = project();
  for (const command of [
    'git commit -m "refactor: x" -m "E2E-Not-Needed: internal"',
    'git commit --trailer "E2E-Not-Needed: internal" -m "refactor: x"',
    "git commit -F - <<'EOF'\nrefactor: x\n\nE2E-Not-Needed: internal\nEOF",
  ]) {
    const result = hook(cwd, 'bash-guard', { tool_input: { command } });
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /person's decision/);
  }
  writeFileSync(join(cwd, 'msg.txt'), 'refactor: x\n\nE2E-Not-Needed: internal\n');
  assert.equal(hook(cwd, 'bash-guard', { tool_input: { command: 'git commit -F msg.txt' } }).status, 2);
  assert.equal(hook(cwd, 'bash-guard', { tool_input: { command: 'git log --grep "E2E-Not-Needed:"' } }).status, 0);
  assert.equal(hook(cwd, 'bash-guard', { tool_input: { command: 'git commit -m "feat(home): add title"' } }).status, 0);
});
