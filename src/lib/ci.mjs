// What the project's own CI says, read as text: the harness has no YAML parser, so each
// reader looks for one plain line and answers null when it isn't written that way.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = '.github/workflows';
export const VERIFY_WORKFLOW = `${DIR}/verify.yml`;

export function workflows(root) {
  if (!existsSync(join(root, DIR))) return [];
  return readdirSync(join(root, DIR))
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => ({ file: `${DIR}/${name}`, text: readFileSync(join(root, DIR, name), 'utf8') }));
}
const others = (root) => workflows(root).filter(({ file }) => file !== VERIFY_WORKFLOW);

const OLDEST = 20;
// The lowest major a range allows: that is the version the project promises to work on. The
// newest one it allows would change under it (`>=20` is Node 26 today).
export function lowestMajor(range) {
  const majors = [...String(range ?? '').matchAll(/(?:^|[\s|^~>=v])(\d+)(?:\.[\dx*]+)*/g)].map((match) => Number(match[1]));
  return majors.length > 0 ? Math.max(OLDEST, Math.min(...majors)) : null;
}

// The setup-node setting for verify.yml, never a moving one such as lts/*: a new Node release
// must not change what verify says about the same commit.
export function nodeVersionSetting(root, pkg, running = process.versions.node) {
  for (const file of ['.nvmrc', '.node-version']) {
    if (existsSync(join(root, file)) && /^\s*v?\d+/.test(readFileSync(join(root, file), 'utf8'))) return `node-version-file: ${file}`;
  }
  for (const { text } of others(root)) {
    const found = /^\s*(?:-\s+)?node-version:\s*['"]?v?(\d+(?:\.\d+)*(?:\.x)?)['"]?\s*(?:#.*)?$/m.exec(text);
    if (found) return `node-version: '${found[1]}'`;
  }
  const major = lowestMajor(pkg?.volta?.node) ?? lowestMajor(pkg?.engines?.node) ?? Math.max(OLDEST, Number(running.split('.')[0]));
  return `node-version: '${major}'`;
}

export const movingNodeVersion = (text) => /^\s*node-version:\s*['"]?(lts\/\S+|latest|node|current)['"]?\s*$/m.exec(text)?.[1] ?? null;

// The branch lists under pull_request and push, as `branches: [a, b]`.
const BRANCHES = /^(\s+branches:\s*)\[([^\]\n]*)\](.*)$/gm;
const listed = (inner) => inner.split(',').map((name) => name.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);

// The branches verify.yml has to run for: the protected ones and the one work merges into.
export const ciBranches = (config) => [...new Set([...config.branches.protected, config.branches.base])];

export function missingBranches(text, wanted) {
  const lists = [...text.matchAll(BRANCHES)].map((match) => listed(match[2]));
  if (lists.some((list) => list.some((name) => name.includes('*')))) return [];
  return lists.length === 0 ? [] : wanted.filter((branch) => lists.some((list) => !list.includes(branch)));
}

// Adds what is missing. A branch only the workflow names stays: a person put it there.
export function withBranches(text, wanted) {
  return text.replace(BRANCHES, (_line, head, inner, tail) => {
    const now = listed(inner);
    return `${head}[${[...now, ...wanted.filter((branch) => !now.includes(branch))].join(', ')}]${tail}`;
  });
}

// The types an existing pull request title check takes (amannn/action-semantic-pull-request
// with its own `types:` block), or null.
export function titleTypes(root) {
  for (const { file, text } of others(root)) {
    if (!text.includes('action-semantic-pull-request')) continue;
    const block = /^(\s*)types:\s*\|[-+]?[ \t]*\n((?:\1[ \t]+\S.*\n?|[ \t]*\n)+)/m.exec(text);
    const types = (block?.[2] ?? '').split('\n').map((line) => line.trim()).filter((line) => /^[a-z]+$/.test(line));
    if (types.length > 0) return { file, types };
  }
  return null;
}

// Workflows that already run on pull requests and run some of verify's own scripts.
export function repeatedWork(root, scripts) {
  return others(root)
    .filter(({ text }) => /\bpull_request\b/.test(text))
    .map(({ file, text }) => ({ file, scripts: scripts.filter((name) => new RegExp(`\\b(?:pnpm|npm|yarn|bun)(?: run)? ${name}(?![\\w:-])`).test(text)) }))
    .filter((found) => found.scripts.length > 0);
}
