#!/usr/bin/env node
// `hiro-harness blast-radius [--base REF] [--json]`: the map the blast-radius method starts
// from. It reads the diff against where this branch left its base and lists what a symbol
// search alone would miss or what is tedious to collect by hand:
//
//   - exports the change removed or changed, and every other file that still names them,
//     here and in the related repositories (harness.config.json "related")
//   - HTTP routes it removed or changed, and who calls those paths
//   - environment variables it added or removed, and where they are read
//   - migrations, schemas and other stored-data files it touched
//   - files a person may not think of as code: config, CI, lockfiles
//
// It finds candidates, never the answer: the method still has to find the one fact the change
// is safe because of, and prove it. It exits 0 whatever it finds.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { baseRef, changedFiles, mergeBase } from './lib/changes.mjs';
import { git, repoRoot } from './lib/git.mjs';
import { analyse } from './lib/blast.mjs';

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const root = repoRoot(process.cwd());
if (!root) {
  console.error('blast-radius: not inside a git checkout.');
  process.exit(1);
}
const config = loadConfig(root);
const ref = option('--base') ?? baseRef(root, config);
const since = mergeBase(root, ref);
if (!since) {
  console.error(`blast-radius: no base branch "${ref ?? config.branches.base}" to compare with. Pass --base <ref>.`);
  process.exit(1);
}
const diff = git(root, ['-c', 'diff.noprefix=false', 'diff', '-U0', '--no-color', '--no-ext-diff', since]).out;
const files = changedFiles(root, since);
const related = (config.related ?? [])
  .map((repo) => ({ name: repo.name ?? repo.path, path: resolve(root, repo.path ?? '') }))
  .filter((repo) => existsSync(join(repo.path, '.git')) || existsSync(repo.path));
const missingRelated = (config.related ?? []).filter((repo) => !related.some((found) => found.path === resolve(root, repo.path ?? '')));

const result = analyse({ root, diff, files, related, since });
result.base = ref;
result.missingRelated = missingRelated.map((repo) => repo.path);

if (args.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const out = [];
const where = (hits) => (hits.length === 0 ? 'nothing else names it' : hits.map((hit) => `${hit.repo === '.' ? '' : `${hit.repo}:`}${hit.file}${hit.changedHere ? ' (changed on this branch)' : ''}`).join(', '));
out.push(`blast-radius: ${files.length} files changed since ${ref} (${since.slice(0, 9)})`);
if (related.length > 0) out.push(`searched: this repository, ${related.map((repo) => `${repo.name} (${repo.path})`).join(', ')}`);
else out.push('searched: this repository only. Add the repositories that read what this one writes to "related" in harness.config.json.');
for (const path of result.missingRelated) out.push(`not searched: ${path} (not found; check it out beside this one)`);

const section = (title, items, render) => {
  if (items.length === 0) return;
  out.push(`\n${title}`);
  for (const item of items) out.push(`  ${render(item)}`);
};
section('Exports removed or changed (who still names them):', result.exports, (item) => `${item.kind} ${item.name} in ${item.file}: ${where(item.usedBy)}`);
section('Routes removed or changed (who calls the path):', result.routes, (item) => `${item.kind} ${item.method.toUpperCase()} ${item.path} in ${item.file}: ${where(item.usedBy)}`);
section('Environment variables new to the code, or no longer read (every environment must match):', result.env, (item) => `${item.kind === 'added' ? 'new' : 'no longer read'} ${item.name}: ${where(item.usedBy)}`);
section('Stored data (rows written by the old code meet the new code):', result.storage, (file) => file);
section('Configuration, CI and dependencies (reach every environment):', result.config, (file) => file);
if (result.exports.length + result.routes.length + result.env.length + result.storage.length + result.config.length === 0) {
  out.push('\nNo removed or changed export, route, environment variable, migration or config file. The change may still alter behaviour behind an unchanged name: read the diff for defaults, errors and order that moved.');
}
out.push('\nThis is the map, not the answer. Find the one fact the change is safe because of, prove it (the engineering skill, methods/blast-radius.md), and write it under "## Blast radius" in the PR body.');
console.log(out.join('\n'));
