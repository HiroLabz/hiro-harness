// Keeps the end-to-end suite in step with the app, from files and one command, never a
// browser:
//   - every Next.js page route and every API path is visited by at least one spec
//   - a branch that changes app code changes a spec too, unless a person waived it
// Routes are matched against the strings in the specs: `page.goto('/items')`,
// `request.get(\`${API_URL}/items/${id}\`)`, and against the app's own route helpers
// (`page.goto(routes.items.detail(id))`) when e2e.routeHelpers names their modules. A dynamic
// segment matches any value.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { git } from './git.mjs';
import { matchesAny } from './glob.mjs';
import { isBrowserSpec, isTestFile, isVendored } from './tests-scan.mjs';

// The commit trailer a person writes to say a branch's app change needs no spec change.
export const E2E_WAIVER = 'E2E-Not-Needed';
export const WAIVER_LINE = new RegExp(`^${E2E_WAIVER}:[ \\t]*\\S.*$`, 'm');

const PAGE_FILE = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:[cm]?[jt]sx?|mdx)$/;

function trackedFiles(root) {
  return git(root, ['ls-files', '-co', '--exclude-standard', '-z']).out.split('\0').filter((path) => path && !path.endsWith('/') && !isVendored(path));
}

// `web/src/app/(shop)/items/[id]/page.tsx` → `/items/[id]`. Route groups and parallel slots
// leave no segment; a private `_folder` and an intercepting `(.)route` are not routes.
export function pageRoute(path) {
  if (path.includes('node_modules/')) return null;
  const match = PAGE_FILE.exec(path);
  if (!match) return null;
  const segments = [];
  for (const segment of (match[1] ?? '').split('/').filter(Boolean)) {
    if (segment.startsWith('_') || /^\(\.{1,3}\)/.test(segment)) return null;
    if (/^\(.*\)$/.test(segment) || segment.startsWith('@')) continue;
    segments.push(segment);
  }
  return `/${segments.join('/')}`;
}

export function pageRoutes(root) {
  const routes = new Set();
  for (const file of trackedFiles(root)) {
    const route = pageRoute(file);
    if (route) routes.add(route);
  }
  return [...routes].sort();
}

// The API's paths, from a command that prints its OpenAPI document (FastAPI: app.openapi()).
export function apiRoutes(root, command) {
  const result = spawnSync(command, { cwd: root, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
  if (result.status !== 0) return { error: `\`${command}\` exited ${result.status ?? 'without a status'}: ${(result.stderr || result.stdout || '').trim().split('\n').slice(-3).join(' ')}` };
  try {
    const start = result.stdout.indexOf('{');
    const document = JSON.parse(result.stdout.slice(start));
    return { routes: Object.keys(document.paths ?? {}).sort() };
  } catch (error) {
    return { error: `\`${command}\` did not print an OpenAPI document: ${error.message}` };
  }
}

// A route as a pattern: `[id]` and `{id}` are one segment, `[...slug]` one or more,
// `[[...slug]]` none or more.
export function routePattern(route) {
  let source = '';
  for (const segment of route.split('/').filter(Boolean)) {
    if (/^\[\[\.\.\..+\]\]$/.test(segment)) source += '(?:/[^?#]*)?';
    else if (/^\[\.\.\..+\]$/.test(segment)) source += '/[^?#]+';
    else if (/^\[.+\]$/.test(segment) || /^\{.+\}$/.test(segment)) source += '/[^/?#]+';
    else source += `/${segment.replace(/[.*+?^$()|[\]\\]/g, '\\$&')}`;
  }
  return new RegExp(`^${source || '/'}/?$`);
}

// Every path a piece of spec source mentions in a string. A template's `${…}` stands for
// any value, and an origin in front (`${API_URL}`, `http://localhost:8000`) is dropped.
export function mentionedPaths(source) {
  const paths = new Set();
  const STRING = /(['"`])((?:\\.|(?!\1)[^\\])*?)\1/g;
  for (const match of source.matchAll(STRING)) {
    let text = match[2].replace(/\$\{[^}]*\}/g, '~');
    text = text.replace(/^[a-z]+:\/\/[^/]+/i, '').replace(/^~+/, '');
    if (!text.startsWith('/')) continue;
    text = text.split(/[?#\s]/)[0];
    if (text) paths.add(text);
  }
  return [...paths];
}

// Reads the route helpers each module in e2e.routeHelpers exports: every exported function,
// at any depth of an exported object, is called with a placeholder for each argument, and
// every exported string that is a path is taken as it is. Node imports a TypeScript module
// itself (22.18 or later). → { 'routes.items.detail': '/items/~', ... } or { error }.
const READ_HELPERS = `
const [file] = process.argv.slice(1);
const found = {};
function walk(value, name, depth) {
  if (depth > 6) return;
  if (typeof value === 'function') {
    try {
      const path = value('~', '~', '~', '~');
      if (typeof path === 'string') found[name] = { path, call: true };
    } catch {}
  } else if (typeof value === 'string') {
    found[name] = { path: value, call: false };
  } else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) walk(inner, name + '.' + key, depth + 1);
  }
}
let module;
try {
  module = await import(file);
} catch (error) {
  console.error('HELPERS-IMPORT-FAILED ' + String(error?.name ?? 'Error') + ': ' + String(error?.message ?? error).split('\\n')[0]);
  process.exit(1);
}
for (const [key, value] of Object.entries(module)) walk(value, key, 0);
console.log(JSON.stringify(found));
`;

export function routeHelpers(root, modules) {
  if (!Array.isArray(modules)) return { error: `e2e.routeHelpers is a list of module paths, such as ["src/lib/routes.ts"], not ${JSON.stringify(modules)}.` };
  const helpers = {};
  for (const module of modules) {
    const file = join(root, module);
    const result = existsSync(file)
      ? spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', READ_HELPERS, pathToFileURL(file).href], { cwd: root, encoding: 'utf8', timeout: 60_000 })
      : { status: 1, stderr: 'no such file' };
    let found = null;
    try {
      if (result.status === 0) found = JSON.parse(result.stdout.trim().split('\n').pop());
    } catch {
      found = null;
    }
    if (!found) return { error: `The route helpers in ${module} could not be read: ${importFailure(result)}` };
    for (const [name, { path, call }] of Object.entries(found)) {
      const text = path.replace(/%7E/gi, '~').replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#\s]/)[0];
      if (text.startsWith('/')) helpers[name] = { path: text, call };
    }
  }
  return { helpers };
}

// The line of a failed import that says what went wrong, not Node's version banner.
function importFailure(result) {
  const lines = (result.stderr || result.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const marked = lines.find((line) => line.startsWith('HELPERS-IMPORT-FAILED '));
  if (marked) return marked.slice('HELPERS-IMPORT-FAILED '.length);
  return lines.filter((line) => !/^Node\.js v/.test(line)).slice(-2).join(' ') || 'no output';
}

// The project's own TypeScript compiler, which reads the specs: only its syntax tree can tell
// a call in code from the same words in a string, a comment, a regex or JSX text.
export function projectTypescript(root) {
  try {
    return { ts: createRequire(join(root, 'package.json'))('typescript') };
  } catch {
    return { error: 'e2e.routeHelpers reads the specs with the project\'s own `typescript` package, and it is not installed. Add it as a dev dependency.' };
  }
}

// `routes.items.detail` for `routes.items.detail` or `routes?.items.detail`, else null.
function dotted(ts, node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const left = dotted(ts, node.expression);
    return left === null ? null : `${left}.${node.name.text}`;
  }
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return dotted(ts, node.expression);
  return null;
}

// Whether a name or a dotted name is read as a value where it stands: not the name a
// declaration gives, an object key, an import or export, a label, a JSX attribute or tag, or
// the callee of a call (calls are counted on their own).
function readAsValue(ts, node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === node;
  if (ts.isCallExpression(parent) && parent.expression === node) return false;
  for (const role of ['name', 'propertyName', 'label', 'tagName']) if (parent[role] === node) return false;
  return !(ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isQualifiedName(parent));
}

// The paths a spec reaches through route helpers: a call to a helper function
// (`routes.items.detail(item.id)`), or a helper path constant read as a value
// (`page.goto(routes.home)`). Imports, declarations, object keys, types, strings,
// comments, regexes and JSX text never count.
export function helperPaths(ts, source, helpers, fileName = 'spec.tsx') {
  const paths = new Set();
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, /\.[cm]?[jt]sx$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    // A type never opens a page: `typeof login`, an interface member, a type argument.
    if (ts.isTypeNode(node)) return;
    if (ts.isCallExpression(node)) {
      const name = dotted(ts, node.expression);
      if (name && helpers[name]?.call) paths.add(helpers[name].path);
    } else if ((ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)) && !ts.isPropertyAccessExpression(node.parent)) {
      const name = dotted(ts, node);
      if (name && helpers[name] && !helpers[name].call && readAsValue(ts, node)) paths.add(helpers[name].path);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...paths];
}

export function specSources(root, config) {
  return trackedFiles(root)
    .filter((file) => isBrowserSpec(file, config) || /(^|\/)e2e\/.*\.[cm]?[jt]s$/.test(file))
    .filter((file) => existsSync(join(root, file)))
    .map((file) => ({ file, source: readFileSync(join(root, file), 'utf8') }));
}

// The routes no spec visits. `kind` labels them: `page /items/[id]`, `api /items/{item_id}`.
export function uncovered(routes, kind, paths) {
  return routes
    .filter((route) => {
      const pattern = routePattern(route);
      return !paths.some((path) => pattern.test(path));
    })
    .map((route) => `${kind} ${route}`);
}

// Whether e2e.routeHelpers is set to something other than nothing or an empty list. A
// value that is not a list is set, so that reading it fails and says what it should be.
export function usesRouteHelpers(config) {
  const value = config.e2e.routeHelpers;
  return value != null && !(Array.isArray(value) && value.length === 0);
}

// Every route the project has, labelled, or an error from the API command.
export function routeCoverage(root, config) {
  const sources = specSources(root, config);
  const paths = sources.flatMap(({ source }) => mentionedPaths(source));
  const missing = [];
  const counted = { page: 0, api: 0 };
  let error = null;
  if (usesRouteHelpers(config)) {
    const read = routeHelpers(root, config.e2e.routeHelpers);
    if (read.error) return { missing, counted, error: read.error, helpersError: true };
    const { ts, error: missingTypescript } = projectTypescript(root);
    if (missingTypescript) return { missing, counted, error: missingTypescript, helpersError: true };
    paths.push(...sources.flatMap(({ file, source }) => helperPaths(ts, source, read.helpers, file)));
  }
  if (config.e2e.pageRoutes) {
    const routes = pageRoutes(root);
    counted.page = routes.length;
    missing.push(...uncovered(routes, 'page', paths));
  }
  if (config.e2e.apiRoutesCommand) {
    const api = apiRoutes(root, config.e2e.apiRoutesCommand);
    if (api.error) error = api.error;
    else {
      counted.api = api.routes.length;
      missing.push(...uncovered(api.routes, 'api', paths));
    }
  }
  return { missing, counted, error };
}

// The app files a branch changed while it changed no spec. Empty when it changed a spec,
// changed no app code, or a commit on the branch carries the waiver.
export function appChangesWithoutSpec(root, config, changed, since) {
  const app = changed.filter((file) => matchesAny(file, config.e2e.appPaths) && !isTestFile(file, config) && !isBrowserSpec(file, config));
  if (app.length === 0) return { app: [], waived: null };
  if (changed.some((file) => isBrowserSpec(file, config))) return { app: [], waived: null };
  const messages = since ? git(root, ['log', '--format=%B%x00', `${since}..HEAD`]).out : '';
  const waiver = messages.split('\0').map((message) => WAIVER_LINE.exec(message)?.[0]).find(Boolean);
  return waiver ? { app: [], waived: waiver.trim() } : { app, waived: null };
}
