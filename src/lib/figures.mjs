// The ratchet's figures beyond the test counts. Each may only improve: the ones where more
// is better (coverage) may only rise, the rest only fall. harness.baseline.json keeps the
// last figure under `figures`; verify tightens it when the code improves and fails when it
// gets worse, unless a person records the drop (--allow-drop "<reason>").
//
//   suppressions          comments that switch a check off: biome-ignore, eslint-disable,
//                         @ts-expect-error, @ts-ignore, @ts-nocheck, istanbul/c8/v8 ignore,
//                         and Python's, Dart's and PHP's own (src/lib/languages.mjs)
//   coverage.<kind>       statements, branches, functions and lines covered, in percent, from
//                         the istanbul report a full test run writes (fast and full tiers)
//   budgets.<kind>        from the project's own TypeScript: functions over the line budget,
//                         functions over the parameter budget, type assertions other than
//                         `as const`, and reads of process.env
//   duplicatedLines       lines in copy-pasted blocks, from the project's jscpd
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { matchesAny } from './glob.mjs';
import { languageOf } from './languages.mjs';
import { isScript, isSource } from './source.mjs';
import { isTestFile } from './tests-scan.mjs';

export const HIGHER_IS_BETTER = (name) => name.startsWith('coverage.');

// Settings, with defaults, or null when the figure is off.
export function ratchetSettings(config) {
  const r = config.ratchet ?? {};
  const on = (value, defaults) => (value ? { ...defaults, ...(value === true ? {} : value) } : null);
  return {
    suppressions: on(r.suppressions, { ignore: [] }),
    coverage: r.coverage ? true : null,
    budgets: on(r.budgets, { paths: ['src/**'], ignore: [], maxFunctionLines: 80, maxParams: 4 }),
    duplication: on(r.duplication, { paths: ['src'], ignore: [], minTokens: 50 }),
  };
}

// --- suppressions ---------------------------------------------------------------------------

export function suppressions(files, read, setting) {
  const found = [];
  for (const file of files) {
    if (!isSource(file) || matchesAny(file, setting.ignore)) continue;
    const { suppress, off } = languageOf(file);
    const pattern = new RegExp(suppress ?? off, 'g');
    read(file)
      .split('\n')
      .forEach((line, index) => {
        for (const match of line.matchAll(pattern)) found.push(`${file}:${index + 1}  ${match[1]}`);
      });
  }
  return { figures: { suppressions: found.length }, where: { suppressions: found } };
}

// --- coverage -------------------------------------------------------------------------------
const percent = (covered, total) => (total === 0 ? 100 : Math.floor((covered / total) * 10000) / 100);

// Totals over an istanbul coverage-final.json, the way istanbul's text summary counts them.
export function coverageFigures(report) {
  const totals = { statements: [0, 0], branches: [0, 0], functions: [0, 0], lines: [0, 0] };
  for (const entry of Object.values(report)) {
    const s = entry.s ?? {};
    for (const id of Object.keys(entry.statementMap ?? {})) {
      totals.statements[1]++;
      if (s[id] > 0) totals.statements[0]++;
    }
    for (const arms of Object.values(entry.b ?? {})) {
      totals.branches[1] += arms.length;
      totals.branches[0] += arms.filter((count) => count > 0).length;
    }
    for (const count of Object.values(entry.f ?? {})) {
      totals.functions[1]++;
      if (count > 0) totals.functions[0]++;
    }
    const lines = new Map();
    for (const [id, location] of Object.entries(entry.statementMap ?? {})) {
      const line = location.start.line;
      lines.set(line, (lines.get(line) ?? 0) + (s[id] ?? 0));
    }
    totals.lines[1] += lines.size;
    totals.lines[0] += [...lines.values()].filter((count) => count > 0).length;
  }
  return Object.fromEntries(Object.entries(totals).map(([kind, [covered, total]]) => [`coverage.${kind}`, percent(covered, total)]));
}

// --- budgets --------------------------------------------------------------------------------
// The project's own TypeScript parses the files: no type check, one file at a time.
export function loadTypeScript(root) {
  try {
    return createRequire(join(root, 'package.json'))('typescript');
  } catch {
    return null;
  }
}

export function budgets(files, read, setting, config, ts) {
  const where = { 'budgets.longFunctions': [], 'budgets.manyParams': [], 'budgets.typeAssertions': [], 'budgets.envReads': [] };
  const FUNCTION = new Set([
    ts.SyntaxKind.FunctionDeclaration,
    ts.SyntaxKind.FunctionExpression,
    ts.SyntaxKind.ArrowFunction,
    ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.Constructor,
    ts.SyntaxKind.GetAccessor,
    ts.SyntaxKind.SetAccessor,
  ]);
  for (const file of files) {
    if (!isScript(file) || isTestFile(file, config) || !matchesAny(file, setting.paths) || matchesAny(file, setting.ignore)) continue;
    const text = read(file);
    const kind = file.endsWith('x') ? ts.ScriptKind.TSX : file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const lines = text.split('\n');
    const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line;
    const nonBlank = (from, to) => {
      let n = 0;
      for (let i = from; i <= to; i++) if (lines[i]?.trim()) n++;
      return n;
    };
    // A function's own lines: its span less the spans of the functions directly inside it.
    const ownLines = (node) => {
      let total = nonBlank(lineOf(node.getStart(source)), lineOf(node.end));
      const inner = (child) => {
        if (FUNCTION.has(child.kind)) total -= nonBlank(lineOf(child.getStart(source)), lineOf(child.end));
        else ts.forEachChild(child, inner);
      };
      ts.forEachChild(node, inner);
      return total;
    };
    const name = (node) => node.name?.getText?.(source) ?? (node.parent && ts.isVariableDeclaration(node.parent) ? node.parent.name.getText(source) : '(anonymous)');
    const at = (node) => `${file}:${lineOf(node.getStart(source)) + 1}`;
    const visit = (node) => {
      if (FUNCTION.has(node.kind)) {
        const own = ownLines(node);
        if (own > setting.maxFunctionLines) where['budgets.longFunctions'].push(`${at(node)}  ${name(node)}: ${own} lines`);
        if (node.parameters.length > setting.maxParams) where['budgets.manyParams'].push(`${at(node)}  ${name(node)}: ${node.parameters.length} parameters`);
      }
      if (ts.isAsExpression(node) && !(ts.isTypeReferenceNode(node.type) && node.type.typeName.getText(source) === 'const')) {
        where['budgets.typeAssertions'].push(`${at(node)}  ${node.getText(source).slice(0, 80)}`);
      }
      if (node.kind === ts.SyntaxKind.TypeAssertionExpression) where['budgets.typeAssertions'].push(`${at(node)}  ${node.getText(source).slice(0, 80)}`);
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'env' && node.expression.getText(source) === 'process') {
        where['budgets.envReads'].push(at(node));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { figures: Object.fromEntries(Object.entries(where).map(([key, list]) => [key, list.length])), where };
}

// --- duplication ----------------------------------------------------------------------------
export function duplication(root, setting) {
  const bin = join(root, 'node_modules/.bin/jscpd');
  if (!existsSync(bin)) return { error: 'ratchet.duplication needs jscpd: add it as a dev dependency (pnpm add -D -E jscpd).' };
  const out = mkdtempSync(join(tmpdir(), 'harness-jscpd-'));
  try {
    const args = ['--min-tokens', String(setting.minTokens), '--reporters', 'json', '--output', out, '--silent', '--absolute', '--format', 'typescript,tsx,javascript,jsx,python,php,dart'];
    if (setting.ignore.length > 0) args.push('--ignore', setting.ignore.join(','));
    const result = spawnSync(bin, [...args, ...setting.paths], { cwd: root, encoding: 'utf8' });
    const reportPath = join(out, 'jscpd-report.json');
    if (!existsSync(reportPath)) return { error: `jscpd wrote no report (exit ${result.status}): ${(result.stderr || result.stdout).trim().slice(-400)}` };
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const rel = (path) => relative(root, path).split('\\').join('/');
    const where = (report.duplicates ?? []).map(
      (clone) => `${rel(clone.firstFile.name)}:${clone.firstFile.start} and ${rel(clone.secondFile.name)}:${clone.secondFile.start}  ${clone.lines} lines`,
    );
    return { figures: { duplicatedLines: report.statistics?.total?.duplicatedLines ?? 0 }, where: { duplicatedLines: where } };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// --- comparing ------------------------------------------------------------------------------
// `measured` and `stored` map figure names to numbers. Returns the figures that got worse,
// and the stored figures as they should now read (improved ones tightened, new ones added).
export function compareFigures(measured, stored = {}) {
  const worse = [];
  const next = { ...stored };
  let tightened = false;
  for (const [name, value] of Object.entries(measured)) {
    const before = stored[name];
    if (before === undefined) {
      next[name] = value;
      tightened = true;
      continue;
    }
    const better = HIGHER_IS_BETTER(name) ? value > before : value < before;
    const fell = HIGHER_IS_BETTER(name) ? value < before : value > before;
    if (fell) worse.push({ name, from: before, to: value });
    else if (better) {
      next[name] = value;
      tightened = true;
    }
  }
  return { worse, next: Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))), tightened };
}

export function figuresMessage(worse, where, allowDrop) {
  const lines = worse.map(({ name, from, to }) => {
    const list = (where[name] ?? []).slice(0, 15).map((item) => `      ${item}`);
    const more = (where[name]?.length ?? 0) > 15 ? [`      ... and ${where[name].length - 15} more`] : [];
    return [`  ${name}: ${from} in the baseline, ${to} now`, ...list, ...more].join('\n');
  });
  return (
    `${lines.join('\n')}\n\nThe code got worse on a figure that may only improve. Undo what made it worse: remove the ` +
    'suppression, cover the code, split the function, drop the cast, read the setting once in config, or share the copied block. ' +
    `Lowering the bar is a person's decision, never an agent's: stop and report it. A person records it with \`${allowDrop}\`.`
  );
}
