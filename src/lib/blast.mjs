// The analysis behind `hiro-harness blast-radius`, kept free of process state so the tests
// can call it on a diff.
import { spawnSync } from 'node:child_process';

// What each language lets another file use by name. JavaScript says `export`; the others are
// judged at the start of a line, where a top-level declaration is.
const JS_EXPORT = /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|type|interface|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/;
const EXPORT_LIST = /^export\s*(?:type\s*)?\{([^}]*)\}/;
const EXPORTS = [
  { files: /\.[cm]?[jt]sx?$/, patterns: [JS_EXPORT] },
  { files: /\.py$/, patterns: [/^(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/, /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=/] },
  {
    files: /\.dart$/,
    patterns: [
      /^(?:(?:abstract|sealed|final|base|interface|mixin)\s+)*(?:class|mixin|enum|extension\s+type|extension|typedef)\s+([A-Za-z]\w*)/,
      /^(?:const|final|late\s+final|var)\s+(?:[\w<>?, ]+\s+)?([A-Za-z]\w*)\s*=/,
      /^(?!(?:return|if|for|while|switch|import|export|part|library|else|await|class|enum|mixin|extension|typedef|const|final|var)\b)[A-Za-z][\w<>?, .]*\s+([A-Za-z]\w*)\s*(?:<[^>]*>)?\(/,
    ],
  },
  { files: /\.php$/, patterns: [/^(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/, /^function\s+([A-Za-z_]\w*)\s*\(/] },
];
// app.get('/x'), router.post("/x"), fastify.route({ method: 'GET', url: '/x' }) is rarer and
// left to the skill. Next.js route handlers are files: app/**/route.ts.
const ROUTE = /(?:\.|->)(get|post|put|patch|delete|head|options|all)\(\s*(['"`])(\/[^'"`]*)\2/i;
// Laravel writes its paths with or without the leading slash.
const LARAVEL_ROUTE = /\bRoute::(get|post|put|patch|delete|options|any)\(\s*(['"])([^'"]*)\2/;
const NAME = '([A-Z][A-Z0-9_]*)';
const ENV_READS = [
  `process\\.env\\.${NAME}`,
  `(?:process\\.env|os\\.environ|Platform\\.environment|dotenv\\.env|\\$_ENV)\\[['"]${NAME}['"]\\]`,
  `import\\.meta\\.env\\.${NAME}`,
  `(?:os\\.environ\\.get|os\\.getenv|\\bgetenv|\\benv|fromEnvironment)\\(\\s*['"]${NAME}['"]`,
].map((source) => new RegExp(source, 'g'));
const ENV_LINE = /^([A-Z][A-Z0-9_]*)=/;
const STORAGE = /(^|\/)(migrations?|drizzle|prisma|schema|db\/schema|alembic)(\/|\.|$)|\.sql$|(^|\/)schema\.[cm]?[jt]s$|(^|\/)models\.py$/i;
const CONFIG = /(^|\/)(\.github\/|Dockerfile|docker-compose|\.env|harness\.config\.json$|package\.json$|pnpm-lock\.yaml$|package-lock\.json$|yarn\.lock$|tsconfig[^/]*\.json$|[^/]*\.config\.[cm]?[jt]s$|mise\.toml$|\.nvmrc$|pyproject\.toml$|uv\.lock$|poetry\.lock$|requirements[^/]*\.txt$|composer\.(json|lock)$|pubspec\.(yaml|lock)$|analysis_options\.yaml$|phpstan\.neon)/;
const IGNORE_SEARCH = [':!*.lock', ':!pnpm-lock.yaml', ':!package-lock.json', ':!**/dist/**', ':!**/.next/**'];

// Parses `git diff -U0` into { file, removed: [lines], added: [lines] } per file.
export function parseDiff(diff) {
  const files = [];
  let current = null;
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (header) {
      current = { file: header[2], removed: [], added: [] };
      files.push(current);
      continue;
    }
    if (!current || line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('-')) current.removed.push(line.slice(1));
    else if (line.startsWith('+')) current.added.push(line.slice(1));
  }
  return files;
}

function exportedNames(lines, file) {
  const names = new Set();
  const patterns = EXPORTS.find(({ files }) => files.test(file))?.patterns ?? [];
  for (const raw of lines) {
    for (const pattern of patterns) {
      const single = pattern.exec(raw);
      if (single) names.add(single[1]);
    }
    const list = EXPORT_LIST.exec(raw.trim());
    if (list) {
      for (const part of list[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim();
        if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
      }
    }
  }
  return names;
}

function routes(lines) {
  const found = new Map();
  for (const line of lines) {
    const match = ROUTE.exec(line) ?? LARAVEL_ROUTE.exec(line);
    if (!match) continue;
    const method = match[1].toLowerCase();
    const path = `/${match[3].replace(/^\//, '')}`;
    found.set(`${method} ${path}`, { method, path });
  }
  return found;
}

function envNames(lines, file) {
  const names = new Set();
  const isEnvFile = /(^|\/)\.env[^/]*$/.test(file);
  for (const line of lines) {
    if (isEnvFile) {
      const match = ENV_LINE.exec(line.trim());
      if (match) names.add(match[1]);
    }
    for (const pattern of ENV_READS) for (const match of line.matchAll(pattern)) names.add(match[1]);
  }
  return names;
}

// Files in `cwd` that name `word`, other than `exclude`. A path segment that changes per
// request (/drafts/:id) is cut at the first parameter, so callers that build the URL match.
function search(cwd, pattern, { word = true, fixed = false, exclude = [] } = {}) {
  const flags = ['grep', '-l', '-I', '--untracked', word ? '-w' : null, fixed ? '-F' : '-E', '-e', pattern, '--', '.', ...IGNORE_SEARCH].filter(Boolean);
  const result = spawnSync('git', flags, { cwd, encoding: 'utf8' });
  if (result.status !== 0 && result.status !== 1) return [];
  return (result.stdout ?? '')
    .split('\n')
    .filter(Boolean)
    .filter((file) => !exclude.includes(file))
    .slice(0, 12);
}

// Whether any file at commit `ref` names `word`.
function namedAt(cwd, word, ref) {
  const result = spawnSync('git', ['grep', '-q', '-I', '-w', '-F', '-e', word, ref, '--', '.', ...IGNORE_SEARCH], { cwd, encoding: 'utf8' });
  return result.status === 0;
}

function searchAll({ root, related }, pattern, options) {
  const here = search(root, pattern, options).map((file) => ({ repo: '.', file }));
  const there = related.flatMap((repo) => search(repo.path, pattern, { ...options, exclude: [] }).map((file) => ({ repo: repo.name, file })));
  return [...here, ...there];
}

function routeStem(path) {
  const stem = path.split(/\/[:{*[]/)[0];
  return stem.length > 1 ? stem : path;
}

export function analyse({ root, diff, files, related = [], since = null }) {
  const parsed = parseDiff(diff);
  const changedSet = new Set(files);
  const exports = [];
  const routeItems = [];
  const env = new Map();
  for (const { file, removed, added } of parsed) {
    if (EXPORTS.some((language) => language.files.test(file))) {
      const before = exportedNames(removed, file);
      const after = exportedNames(added, file);
      for (const name of before) {
        const kind = after.has(name) ? 'changed' : 'removed';
        // A changed export that every other file already moved with is still worth reading:
        // the callers are listed either way, and the ones this branch also changed are marked.
        const usedBy = searchAll({ root, related }, name, { exclude: [file] }).map((hit) => ({ ...hit, changedHere: hit.repo === '.' && changedSet.has(hit.file) }));
        exports.push({ kind, name, file, usedBy });
      }
      const routesBefore = routes(removed);
      const routesAfter = routes(added);
      for (const [key, route] of routesBefore) {
        const kind = routesAfter.has(key) ? 'changed' : 'removed';
        const usedBy = searchAll({ root, related }, routeStem(route.path), { word: false, fixed: true, exclude: [file] });
        routeItems.push({ kind, ...route, file, usedBy });
      }
    }
    const envBefore = envNames(removed, file);
    const envAfter = envNames(added, file);
    for (const name of envAfter) if (!envBefore.has(name) && !env.has(name)) env.set(name, 'added');
    for (const name of envBefore) if (!envAfter.has(name)) env.set(name, 'removed');
  }
  // A variable is new when the base tree never named it, and gone when nothing names it now.
  // One the branch only reads in another place is neither: every environment already has it.
  const envItems = [...env]
    .map(([name, kind]) => ({ kind, name }))
    .filter(({ name, kind }) => (kind === 'added' ? !(since && namedAt(root, name, since)) : search(root, name).length === 0))
    .map((item) => ({ ...item, usedBy: searchAll({ root, related }, item.name, {}) }));
  return {
    files,
    exports,
    routes: routeItems,
    env: envItems,
    storage: files.filter((file) => STORAGE.test(file)),
    config: files.filter((file) => CONFIG.test(file)),
  };
}
