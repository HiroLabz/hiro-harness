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
  return git(root, ['ls-files', '-co', '--exclude-standard', '-z']).out.split('\0').filter((path) => path && !isVendored(path));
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
      if (typeof path === 'string') found[name] = path;
    } catch {}
  } else if (typeof value === 'string') {
    found[name] = value;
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
    for (const [name, path] of Object.entries(found)) {
      const text = path.replace(/%7E/gi, '~').replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#\s]/)[0];
      if (text.startsWith('/')) helpers[name] = text;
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

// Spec source with only its code left: comments, the text of strings and regular expressions
// become spaces, and the `${…}` code inside a template stays. A helper named in a comment,
// a test title or any other string is not a visit.
export function codeOnly(source) {
  let out = '';
  let i = 0;
  const templates = []; // brace depth of each `${` we are inside, innermost last
  let depth = 0;
  let last = ''; // the last significant code character, to tell a regex from a division
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  const quoted = (quote, from) => {
    let j = from + 1;
    while (j < source.length && source[j] !== quote && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
    return Math.min(j + 1, source.length);
  };
  // From inside a template's text, to the end of the template or the start of a `${`.
  const templateText = (from) => {
    let j = from;
    while (j < source.length && source[j] !== '`' && !(source[j] === '$' && source[j + 1] === '{')) j += source[j] === '\\' ? 2 : 1;
    if (j >= source.length) return { end: source.length, opens: false };
    return source[j] === '`' ? { end: j + 1, opens: false } : { end: j + 2, opens: true };
  };
  const enterTemplate = (from) => {
    const { end, opens } = templateText(from);
    out += blank(source.slice(i, end));
    if (opens) {
      templates.push(depth);
      out = out.slice(0, -2) + '${';
    }
    i = end;
    last = opens ? '{' : '`';
  };
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === '/' && (last === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(last))) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length && source[j] !== '\n' && (inClass || source[j] !== '/')) {
        if (source[j] === '\\') j += 1;
        else if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        j += 1;
      }
      const stop = Math.min(j + 1, source.length);
      out += blank(source.slice(i, stop));
      i = stop;
      last = '/';
    } else if (char === "'" || char === '"') {
      const stop = quoted(char, i);
      out += blank(source.slice(i, stop));
      i = stop;
      last = char;
    } else if (char === '`') {
      enterTemplate(i + 1);
    } else if (char === '}' && templates.length > 0 && depth === templates[templates.length - 1]) {
      templates.pop();
      out += '}';
      i += 1;
      enterTemplate(i);
    } else {
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      if (!/\s/.test(char)) last = char;
      out += char;
      i += 1;
    }
  }
  return out;
}

// The paths a piece of spec source reaches through route helpers: a call
// `routes.items.detail(...)`, or a path constant `routes.home` used as a value.
export function helperPaths(source, helpers) {
  const paths = new Set();
  const code = codeOnly(source).replace(/\?\./g, '.');
  for (const [name, path] of Object.entries(helpers)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<![\\w$.])${escaped}(?![\\w$.])`).test(code)) paths.add(path);
  }
  return [...paths];
}

export function specSources(root, config) {
  return trackedFiles(root)
    .filter((file) => isBrowserSpec(file, config) || /(^|\/)e2e\/.*\.[cm]?[jt]s$/.test(file))
    .filter((file) => existsSync(join(root, file)))
    .map((file) => readFileSync(join(root, file), 'utf8'));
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
  const paths = sources.flatMap(mentionedPaths);
  const missing = [];
  const counted = { page: 0, api: 0 };
  let error = null;
  if (usesRouteHelpers(config)) {
    const read = routeHelpers(root, config.e2e.routeHelpers);
    if (read.error) return { missing, counted, error: read.error, helpersError: true };
    paths.push(...sources.flatMap((source) => helperPaths(source, read.helpers)));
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
