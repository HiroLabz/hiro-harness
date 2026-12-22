// The checks and ratchet figures beyond the test counts: markers in every file, the
// line limit, migration order, the figures that may only improve, CI's check that the
// baseline was not loosened by hand, and the audit and bundle commands.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, harness, project, readJson, REPO, scratch, writeJson } from './support.mjs';

// Code from before a check, committed without the hooks (they would judge it).
function commitAll(cwd, message) {
  git(cwd, 'add', '-A');
  const result = git(cwd, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', message);
  assert.equal(result.status, 0, result.stderr);
}

function configure(cwd, change) {
  const config = readJson(cwd, 'harness.config.json');
  change(config);
  writeJson(cwd, 'harness.config.json', config);
}

// The project with `files` committed on the base branch too, so they are old code.
function withBase(files, change = () => {}) {
  const cwd = project();
  configure(cwd, change);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(cwd, path, '..'), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }
  commitAll(cwd, 'chore: the base');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  return cwd;
}

const lines = (n, prefix = 'export const') => Array.from({ length: n }, (_, i) => `${prefix} v${i} = ${i};`).join('\n') + '\n';

// --- markers --------------------------------------------------------------------------------

test('checks.markers "all" fails on a TODO in old code too; "added" leaves old code alone', () => {
  const cwd = withBase({ 'src/old.ts': '// TODO: tidy this\nexport const a = 1;\n' });
  assert.equal(harness(cwd, 'verify').status, 0, 'the default judges added lines only');
  configure(cwd, (config) => {
    config.checks = { ...config.checks, markers: 'all' };
  });
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /markers: FAILED\n {2}src\/old\.ts:1 {2}TODO/);
  writeFileSync(join(cwd, 'src/old.ts'), '// harness-allow: the vendor fixes it in 2.0, ABC-9\n// TODO: tidy this\nexport const a = 1;\n');
  assert.equal(harness(cwd, 'verify').status, 0);
});

test('with markers "all", a TODO on an added line is reported once, by the markers check', () => {
  const cwd = withBase({}, (config) => {
    config.checks = { ...config.checks, markers: 'all' };
  });
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.ts'), '// FIXME later\nexport const a = 1;\n');
  const result = harness(cwd, 'verify', ['--changed']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /comments: PASSED/);
  assert.match(result.stderr, /markers: FAILED\n {2}src\/a\.ts:1 {2}FIXME/);
});

// --- the line limit -------------------------------------------------------------------------

test('checks.maxLines: files over it at adoption are listed, may shrink and never grow', () => {
  const cwd = withBase({ 'src/big.ts': lines(12), 'src/small.ts': lines(3) }, (config) => {
    config.checks = { ...config.checks, maxLines: { limit: 10, ignore: ['.claude/**'] } };
  });
  const adopted = harness(cwd, 'verify');
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').maxLinesExempt, { 'src/big.ts': 12 });
  assert.match(adopted.stdout, /max lines: PASSED \(no source file over 10 lines of code; 1 older files over it, none grown\)/);

  writeFileSync(join(cwd, 'src/big.ts'), `${lines(12)}// a comment is not code\n\nexport const more = 1;\n`);
  const grown = harness(cwd, 'verify');
  assert.equal(grown.status, 1);
  assert.match(grown.stderr, /max lines: FAILED\n {2}src\/big\.ts: 13 lines of code; it was 12 and may not grow/);

  writeFileSync(join(cwd, 'src/big.ts'), lines(11));
  writeFileSync(join(cwd, 'src/new.ts'), lines(11));
  const fresh = harness(cwd, 'verify');
  assert.match(fresh.stderr, /src\/new\.ts: 11 lines of code \(the limit is 10\)/);

  rmSync(join(cwd, 'src/new.ts'));
  assert.equal(harness(cwd, 'verify').status, 0);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').maxLinesExempt, { 'src/big.ts': 11 }, 'a file that shrank is held to its new size');
  writeFileSync(join(cwd, 'src/big.ts'), lines(4));
  assert.equal(harness(cwd, 'verify').status, 0);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').maxLinesExempt, {}, 'under the limit, it leaves the list');
});

// --- migrations -----------------------------------------------------------------------------

test('checks.migrations: a merged migration is never edited, and a new one sorts after the last', () => {
  const cwd = withBase(
    { 'db/migrations/0000_initial.sql': 'create table a();\n', 'db/migrations/0001_b.sql': 'create table b();\n' },
    (config) => {
      config.checks = { ...config.checks, migrations: 'db/migrations/*.sql' };
    },
  );
  writeFileSync(join(cwd, 'db/migrations/0002_c.sql'), 'create table c();\n');
  const ok = harness(cwd, 'verify');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /migrations: PASSED \(2 on the base branch untouched; 1 new, after them\)/);

  writeFileSync(join(cwd, 'db/migrations/0001_b.sql'), 'create table b(id int);\n');
  const edited = harness(cwd, 'verify');
  assert.equal(edited.status, 1);
  assert.match(edited.stderr, /migrations: FAILED\n {2}db\/migrations\/0001_b\.sql: edited, but it is on the base branch/);

  git(cwd, 'checkout', 'db/migrations/0001_b.sql');
  writeFileSync(join(cwd, 'db/migrations/0001_also.sql'), 'create table d();\n');
  assert.match(harness(cwd, 'verify').stderr, /0001_also\.sql: new, but it sorts before db\/migrations\/0001_b\.sql/);
});

// --- figures --------------------------------------------------------------------------------

test('ratchet.suppressions: adopted, may only fall, and a recorded drop moves only the figure', () => {
  const cwd = withBase({ 'src/a.ts': '// biome-ignore lint/style: generated\nexport const a = 1;\n' }, (config) => {
    config.ratchet = { suppressions: true };
  });
  const adopted = harness(cwd, 'verify');
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').figures, { suppressions: 1 });
  commitAll(cwd, 'chore: adopt the figure');

  writeFileSync(join(cwd, 'src/b.ts'), '// @ts-expect-error the types lag\nexport const b: number = "x";\n');
  const worse = harness(cwd, 'verify');
  assert.equal(worse.status, 1);
  assert.match(worse.stderr, /ratchet figures: FAILED\n {2}suppressions: 1 in the baseline, 2 now\n {6}src\/a\.ts:1 {2}biome-ignore\n {6}src\/b\.ts:1 {2}@ts-expect-error/);
  assert.match(worse.stderr, /--allow-drop "<reason>"/);

  const dropped = harness(cwd, 'verify', ['--allow-drop', 'the generated client needs it']);
  assert.equal(dropped.status, 0, dropped.stderr);
  const baseline = readJson(cwd, 'harness.baseline.json');
  assert.deepEqual(baseline.figures, { suppressions: 2 });
  assert.deepEqual(baseline.drops.at(-1).figures, { suppressions: { from: 1, to: 2 } });

  rmSync(join(cwd, 'src/a.ts'));
  rmSync(join(cwd, 'src/b.ts'));
  assert.equal(harness(cwd, 'verify').status, 0);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').figures, { suppressions: 0 }, 'an improvement tightens the figure');
});

test('a figure drop does not let the test counts fall', () => {
  const cwd = withBase({ 'src/a.test.ts': "it('a', () => {});\nit('b', () => {});\n", 'src/c.ts': '// @ts-expect-error the types lag\nexport const c = 1;\n' }, (config) => {
    config.ratchet = { suppressions: true };
  });
  assert.equal(harness(cwd, 'verify').status, 0);
  commitAll(cwd, 'chore: adopt');
  writeFileSync(join(cwd, 'src/d.ts'), '// @ts-expect-error the types lag\nexport const d = 1;\n');
  assert.equal(harness(cwd, 'verify', ['--allow-drop', 'one more for the generated client']).status, 0);
  writeFileSync(join(cwd, 'src/a.test.ts'), "it('a', () => {});\n");
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ratchet: FAILED\n {2}testCases: 2 on development, 1 now/);
});

test('ratchet.coverage: measured from a full run, never from the changed tier', () => {
  const cwd = withBase({}, (config) => {
    config.ratchet = { coverage: true };
    config.verify.steps = [{ name: 'test', run: 'node coverage.mjs' }];
  });
  const report = (hits) => ({
    '/x/src/a.ts': { path: '/x/src/a.ts', statementMap: { 0: { start: { line: 1 }, end: { line: 1 } }, 1: { start: { line: 2 }, end: { line: 2 } } }, s: { 0: 1, 1: hits }, branchMap: {}, b: {}, fnMap: {}, f: {} },
  });
  const writeReport = (hits) =>
    writeFileSync(join(cwd, 'coverage.mjs'), `import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('coverage', { recursive: true });\nwriteFileSync('coverage/coverage-final.json', ${JSON.stringify(JSON.stringify(report(hits)))});\n`);
  writeReport(0);
  const first = harness(cwd, 'verify');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readJson(cwd, 'harness.baseline.json').figures['coverage.statements'], 50);
  assert.match(git(cwd, 'status', '--porcelain').stdout, /harness\.baseline\.json/);
  assert.match(git(cwd, 'rev-parse', '--git-dir').stdout, /\.git/);

  writeReport(3);
  assert.equal(harness(cwd, 'verify').status, 0);
  assert.equal(readJson(cwd, 'harness.baseline.json').figures['coverage.statements'], 100);

  writeReport(0);
  const fell = harness(cwd, 'verify');
  assert.equal(fell.status, 1);
  assert.match(fell.stderr, /coverage\.statements: 100 in the baseline, 50 now/);
  const changed = harness(cwd, 'verify', ['--changed']);
  assert.match(changed.stdout, /coverage figures: skipped \(the changed tier runs only the related tests\)/);
});

test('a run that only tightened the baseline after its steps is still recorded as a pass', () => {
  const cwd = withBase({}, (config) => {
    config.ratchet = { coverage: true };
    config.verify.steps = [{ name: 'test', run: 'node coverage.mjs' }];
  });
  writeFileSync(
    join(cwd, 'coverage.mjs'),
    "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('coverage', { recursive: true });\nwriteFileSync('coverage/coverage-final.json', '{}');\n",
  );
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /the run itself changed files/);
});

// The scratch project borrows this package's own dev dependencies, as an app has its own.
function borrow(cwd, name) {
  mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true });
  symlinkSync(join(REPO, 'node_modules', name), join(cwd, 'node_modules', name));
  if (name === 'jscpd') symlinkSync(join(REPO, 'node_modules/.bin/jscpd'), join(cwd, 'node_modules/.bin/jscpd'));
}

test('ratchet.budgets: long functions, many parameters, casts and process.env reads, from TypeScript', () => {
  const body = Array.from({ length: 6 }, (_, i) => `  const x${i} = ${i};`).join('\n');
  const cwd = withBase(
    {
      'src/a.ts': `export function long(a: number) {\n${body}\n  return a;\n}\nexport const wide = (a: number, b: number, c: number) => a + b + c;\nexport const k = { a: 1 } as const;\n`,
      'src/a.test.ts': `it('casts freely', () => { const v = 1 as unknown as string; process.env.X; });\n`,
    },
    (config) => {
      config.ratchet = { budgets: { maxFunctionLines: 5, maxParams: 2 } };
    },
  );
  borrow(cwd, 'typescript');
  const adopted = harness(cwd, 'verify');
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(readJson(cwd, 'harness.baseline.json').figures, {
    'budgets.envReads': 0,
    'budgets.longFunctions': 1,
    'budgets.manyParams': 1,
    'budgets.typeAssertions': 0,
  });
  commitAll(cwd, 'chore: adopt');
  writeFileSync(join(cwd, 'src/b.ts'), 'export const port = Number(process.env.PORT) as number;\n');
  const worse = harness(cwd, 'verify');
  assert.equal(worse.status, 1);
  assert.match(worse.stderr, /budgets\.envReads: 0 in the baseline, 1 now\n {6}src\/b\.ts:1/);
  assert.match(worse.stderr, /budgets\.typeAssertions: 0 in the baseline, 1 now/);
});

test('ratchet.budgets without typescript in the project says what to add', () => {
  const cwd = withBase({ 'src/a.ts': 'export const a = 1;\n' }, (config) => {
    config.ratchet = { budgets: true };
  });
  const result = harness(cwd, 'verify');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /budgets: FAILED\nratchet\.budgets reads the code with the project's own TypeScript/);
});

test('ratchet.duplication: copied blocks, from jscpd', () => {
  const block = Array.from({ length: 12 }, (_, i) => `  total += values[${i}] * ${i + 1} - offset;`).join('\n');
  const fn = (name) => `export function ${name}(values: number[], offset: number) {\n  let total = 0;\n${block}\n  return total;\n}\n`;
  const cwd = withBase({ 'src/a.ts': fn('a') }, (config) => {
    config.ratchet = { duplication: { minTokens: 30 } };
  });
  borrow(cwd, 'jscpd');
  const adopted = harness(cwd, 'verify');
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.equal(readJson(cwd, 'harness.baseline.json').figures.duplicatedLines, 0);
  commitAll(cwd, 'chore: adopt');
  writeFileSync(join(cwd, 'src/b.ts'), fn('b'));
  const copied = harness(cwd, 'verify');
  assert.equal(copied.status, 1);
  assert.match(copied.stderr, /duplicatedLines: 0 in the baseline, \d+ now\n {6}src\/(a|b)\.ts:\d+ and src\/(a|b)\.ts:\d+/);
});

// --- CI: the baseline was not loosened by hand ------------------------------------------------

test('verify --check fails a figure loosened by hand, unless a person approved it', () => {
  const cwd = withBase({ 'src/a.ts': '// biome-ignore lint: x\nexport const a = 1;\n' }, (config) => {
    config.ratchet = { suppressions: true };
  });
  harness(cwd, 'verify');
  commitAll(cwd, 'chore: adopt');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  writeJson(cwd, 'harness.baseline.json', { ...readJson(cwd, 'harness.baseline.json'), figures: { suppressions: 5 } });
  const result = harness(cwd, 'verify', ['--check']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /baseline: FAILED\n {2}figure suppressions loosened from 1 to 5/);
  const approved = harness(cwd, 'verify', ['--check'], { env: { ...process.env, HARNESS_BASELINE_APPROVED: 'true' } });
  assert.equal(approved.status, 0, approved.stderr);
});

test('verify --check fails a baseline whose maxLinesExempt was deleted: that is not first adoption', () => {
  const cwd = withBase({ 'src/big.ts': lines(12) }, (config) => {
    config.checks = { ...config.checks, maxLines: { limit: 10, ignore: ['.claude/**'] } };
  });
  const adopting = harness(cwd, 'verify', ['--check']);
  assert.equal(adopting.status, 0, adopting.stderr);
  assert.equal(harness(cwd, 'verify').status, 0);
  commitAll(cwd, 'chore: adopt');
  git(cwd, 'branch', '-f', 'development', 'HEAD');
  const { maxLinesExempt, ...rest } = readJson(cwd, 'harness.baseline.json');
  assert.deepEqual(maxLinesExempt, { 'src/big.ts': 12 });

  writeJson(cwd, 'harness.baseline.json', rest);
  writeFileSync(join(cwd, 'src/big.ts'), lines(40));
  const removed = harness(cwd, 'verify', ['--check']);
  assert.equal(removed.status, 1, removed.stdout);
  assert.match(removed.stderr, /baseline: FAILED\n {2}maxLinesExempt removed: without it every file over the line limit passes as first adoption/);
  rmSync(join(cwd, 'harness.baseline.json'));
  assert.match(harness(cwd, 'verify', ['--check']).stderr, /maxLinesExempt removed/, 'deleting the whole file is the same');
});

test('verify --check with no base branch fails: the ratchet would measure nothing', () => {
  const cwd = project();
  git(cwd, 'branch', '-D', 'development');
  const result = harness(cwd, 'verify', ['--check']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ratchet: FAILED\nNo development to compare with/);
});

// --- audit ------------------------------------------------------------------------------------

// A fake osv-scanner on PATH that prints `report` and exits with `status`.
function osvStub(report, status = 1) {
  const dir = scratch('harness-osv-');
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
  writeFileSync(join(dir, 'osv-scanner'), `#!/bin/sh\ncat "${dir}/report.json"\nexit ${status}\n`);
  chmodSync(join(dir, 'osv-scanner'), 0o755);
  return { ...process.env, PATH: `${dir}:${process.env.PATH}` };
}
const pkg = (name, groups) => ({
  package: { name, version: '1.0.0' },
  groups: groups.map(([id, max]) => ({ ids: [id], max_severity: max })),
  vulnerabilities: groups.map(([id]) => ({ id })),
});

test('audit fails on a HIGH or CRITICAL advisory and passes on a moderate one', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  const bad = harness(cwd, 'audit', [], { env: osvStub({ results: [{ packages: [pkg('tinypool', [['GHSA-1', '9.5']]), pkg('glob', [['GHSA-2', '6.3']])] }] }) });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /audit: FAILED\n {2}tinypool@1\.0\.0 {2}GHSA-1 {2}critical \(9\.5\)/);
  assert.doesNotMatch(bad.stderr, /glob/);

  const ok = harness(cwd, 'audit', [], { env: osvStub({ results: [{ packages: [pkg('glob', [['GHSA-2', '6.3']])] }] }) });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /audit: PASSED \(no high or worse advisory in pnpm-lock\.yaml; 1 below high\)/);
  assert.equal(harness(cwd, 'audit', ['--severity', 'moderate'], { env: osvStub({ results: [{ packages: [pkg('glob', [['GHSA-2', '6.3']])] }] }) }).status, 1);
});

test('audit fails on an advisory with no severity, malware included, at any floor', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  const env = osvStub({ results: [{ packages: [pkg('evil', [['MAL-2026-1', '']]), pkg('vague', [['PYSEC-1', undefined]]), pkg('glob', [['GHSA-2', '6.3']])] }] });
  for (const args of [[], ['--severity', 'critical']]) {
    const result = harness(cwd, 'audit', args, { env });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /audit: FAILED\n {2}evil@1\.0\.0 {2}MAL-2026-1 {2}unknown severity\n {2}vague@1\.0\.0 {2}PYSEC-1 {2}unknown severity\n\n/);
    assert.doesNotMatch(result.stderr, /glob/);
  }

  // No score, but the database's own word for it: that is a known severity.
  const worded = pkg('worded', [['GHSA-3', '']]);
  worded.vulnerabilities[0].database_specific = { severity: 'MODERATE' };
  const known = harness(cwd, 'audit', [], { env: osvStub({ results: [{ packages: [worded] }] }) });
  assert.equal(known.status, 0, known.stderr);
  assert.match(known.stdout, /1 below high/);
});

test('audit without osv-scanner, or when the scanner itself fails, fails and says why', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  const missing = harness(cwd, 'audit', [], { env: { ...process.env, PATH: '/nonexistent' } });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /osv-scanner is not installed/);
  const broken = harness(cwd, 'audit', [], { env: osvStub({}, 127) });
  assert.match(broken.stderr, /osv-scanner failed \(exit 127\)/);
});

// --- bundle -----------------------------------------------------------------------------------

test('bundle fails a chunk or a total over its gzipped ceiling', () => {
  const cwd = project();
  mkdirSync(join(cwd, 'dist/chunks'), { recursive: true });
  // Random-looking text gzips poorly, so its size is close to its length.
  const noise = (kb) => Array.from({ length: kb * 64 }, (_, i) => ((i * 2654435761) % 4294967296).toString(36)).join(';');
  writeFileSync(join(cwd, 'dist/chunks/big.js'), noise(40));
  writeFileSync(join(cwd, 'dist/chunks/small.js'), 'export const a = 1;\n');
  const over = harness(cwd, 'bundle', ['--dir', 'dist', '--max-chunk', '5']);
  assert.equal(over.status, 1);
  assert.match(over.stderr, /bundle: FAILED\n {2}dist\/chunks\/big\.js: [\d.]+ KB gzipped \(the ceiling for one file is 5 KB\)/);
  const ok = harness(cwd, 'bundle', ['--dir', 'dist', '--max-chunk', '500', '--max-total', '500']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /bundle: PASSED \(2 files, [\d.]+ KB gzipped; largest [\d.]+ KB\)/);
  assert.match(harness(cwd, 'bundle', ['--dir', 'missing', '--max-total', '1']).stderr, /missing does not exist\. Run the build first/);
});
