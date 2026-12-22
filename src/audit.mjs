#!/usr/bin/env node
// audit: no dependency with a known HIGH or CRITICAL vulnerability, from osv-scanner. An
// advisory with no severity (malware, MAL-*, has none) fails too: nothing says it is minor.
//
//   hiro-harness audit [--lockfile pnpm-lock.yaml] [--severity high|critical|moderate]
//
// A verify step (`"run": "hiro-harness audit"`, tier full: it needs the network). An
// advisory a person has decided to live with goes in osv-scanner.toml, which osv-scanner
// reads itself, with its reason and an ignoreUntil date:
//   [[IgnoredVulns]]
//   id = "GHSA-xxxx-xxxx-xxxx"
//   ignoreUntil = 2027-01-31
//   reason = "dev-only; the fix needs vitest 5 (CU-86abc123)"
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './lib/git.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const root = repoRoot(process.cwd()) ?? process.cwd();
const LOCKFILES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'uv.lock', 'poetry.lock', 'requirements.txt', 'pubspec.lock', 'composer.lock'];
const named = option('--lockfile');
// Every lockfile at the root: a web app beside a Python service has two.
const lockfiles = named ? [named] : LOCKFILES.filter((file) => existsSync(join(root, file)));
const RANK = { low: 0, moderate: 1, medium: 1, high: 2, critical: 3 };
const floor = RANK[(option('--severity', 'high') ?? '').toLowerCase()];

function fail(message) {
  console.error(`audit: FAILED\n${message}`);
  process.exit(1);
}

if (floor === undefined) fail('--severity is one of moderate, high, critical.');
if (lockfiles.length === 0 || !lockfiles.every((file) => existsSync(join(root, file)))) fail(`No lockfile to scan (looked for ${LOCKFILES.join(', ')}). Name it with --lockfile.`);

const scan = spawnSync('osv-scanner', ['scan', 'source', '--format', 'json', ...lockfiles.flatMap((file) => ['--lockfile', file])], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
if (scan.error?.code === 'ENOENT') fail('osv-scanner is not installed. Install the version the project pins (mise install, or https://google.github.io/osv-scanner/installation/).');
// 0: nothing found; 1: something found; anything else is the scanner's own error.
if (scan.status !== 0 && scan.status !== 1) fail(`osv-scanner failed (exit ${scan.status}):\n${(scan.stderr || scan.stdout).trim().slice(-2000)}`);

let report;
try {
  report = JSON.parse(scan.stdout || '{}');
} catch (error) {
  fail(`osv-scanner's output is not JSON: ${error.message}`);
}

// A CVSS base score's band, else the advisory database's own word for it; -1 when neither.
function rank(score, vulnerabilities) {
  const n = Number.parseFloat(score);
  if (Number.isFinite(n)) return n >= 9 ? 3 : n >= 7 ? 2 : n >= 4 ? 1 : 0;
  const words = vulnerabilities.map((v) => RANK[String(v.database_specific?.severity ?? '').toLowerCase()] ?? -1);
  return Math.max(-1, ...words);
}
const NAME = ['low', 'moderate', 'high', 'critical'];

const found = [];
let below = 0;
for (const result of report.results ?? []) {
  for (const pkg of result.packages ?? []) {
    for (const group of pkg.groups ?? []) {
      const vulnerabilities = (pkg.vulnerabilities ?? []).filter((v) => group.ids.includes(v.id));
      const level = rank(group.max_severity, vulnerabilities);
      if (level >= floor || level < 0) found.push(`  ${pkg.package.name}@${pkg.package.version}  ${group.ids[0]}  ${NAME[level] ?? 'unknown severity'}${group.max_severity ? ` (${group.max_severity})` : ''}`);
      else below++;
    }
  }
}

if (found.length > 0) {
  fail(
    `${found.join('\n')}\n\nUpgrade the package (or the one that depends on it) to a version with the fix: ` +
      '`pnpm why <package>` shows who pulls it in. If a person decides to live with it for now, record it in ' +
      'osv-scanner.toml with its reason and an ignoreUntil date.',
  );
}
const note = below > 0 ? `; ${below} below ${NAME[floor]}` : '';
console.log(`audit: PASSED (no ${NAME[floor]} or worse advisory in ${lockfiles.join(', ')}${note})`);
