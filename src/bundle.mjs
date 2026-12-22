#!/usr/bin/env node
// bundle: the JavaScript a build ships stays under its ceilings, gzipped as a server sends
// it, so an accidental heavy dependency fails the gate instead of reaching users.
//
//   hiro-harness bundle --dir .next/static/chunks --max-chunk 250 --max-total 1500
//
// Sizes are in KB (1024 bytes) after gzip. --max-chunk caps every one file; --max-total caps
// them all together. A verify step after the build step, in the same tier.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { repoRoot } from './lib/git.mjs';

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const root = repoRoot(process.cwd()) ?? process.cwd();
const dir = option('--dir');
const maxChunk = Number(option('--max-chunk') ?? Number.POSITIVE_INFINITY);
const maxTotal = Number(option('--max-total') ?? Number.POSITIVE_INFINITY);

function fail(message) {
  console.error(`bundle: FAILED\n${message}`);
  process.exit(1);
}

if (!dir) fail('usage: hiro-harness bundle --dir <build output> [--max-chunk KB] [--max-total KB]');
if (!Number.isFinite(maxChunk) && !Number.isFinite(maxTotal)) fail('Give a ceiling: --max-chunk KB, --max-total KB or both.');
if (Number.isNaN(maxChunk) || Number.isNaN(maxTotal)) fail('--max-chunk and --max-total are numbers of KB.');
const absolute = join(root, dir);
if (!existsSync(absolute)) fail(`${dir} does not exist. Run the build first: this step belongs after it.`);

function* scripts(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* scripts(path);
    else if (/\.[cm]?js$/.test(entry.name)) yield path;
  }
}

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;
const sizes = [...scripts(absolute)]
  .map((path) => ({ file: relative(root, path).split('\\').join('/'), gzip: gzipSync(readFileSync(path)).length, raw: statSync(path).size }))
  .sort((a, b) => b.gzip - a.gzip);
if (sizes.length === 0) fail(`${dir} holds no JavaScript. Check --dir.`);
const total = sizes.reduce((sum, item) => sum + item.gzip, 0);

const problems = [];
for (const item of sizes) if (kb(item.gzip) > maxChunk) problems.push(`  ${item.file}: ${kb(item.gzip)} KB gzipped (the ceiling for one file is ${maxChunk} KB)`);
if (kb(total) > maxTotal) problems.push(`  all ${sizes.length} files: ${kb(total)} KB gzipped (the ceiling is ${maxTotal} KB)`);
if (problems.length > 0) {
  const largest = sizes.slice(0, 5).map((item) => `  ${kb(item.gzip)} KB  ${item.file}`).join('\n');
  fail(
    `${problems.join('\n')}\n\nThe largest:\n${largest}\n\nFind what grew (a new dependency, an import that pulls in a whole library) ` +
      'and load it lazily or import less of it. Raising a ceiling is a person\'s decision, recorded in harness.config.json.',
  );
}
console.log(`bundle: PASSED (${sizes.length} files, ${kb(total)} KB gzipped; largest ${kb(sizes[0].gzip)} KB)`);
