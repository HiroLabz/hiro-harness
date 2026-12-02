#!/usr/bin/env node
// `hiro-harness doctor [--json]`: is the harness working in this checkout? One line per
// check, each failure with its fix. Exits 1 when any error-level check fails; warnings
// (gh, the packageManager field, the workflow) are printed and don't fail it.
import { checks } from './lib/preflight.mjs';
import { repoRoot } from './lib/git.mjs';

const root = repoRoot(process.cwd()) ?? process.cwd();
const results = checks(root);
const ok = results.every((check) => check.ok || check.level !== 'error');

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ ok, root, checks: results }, null, 2));
} else {
  for (const check of results) {
    const mark = check.ok ? '✓' : check.level === 'error' ? '✗' : '!';
    console.log(`${mark} ${check.id}: ${check.message}${check.fix ? `\n    fix: ${check.fix}` : ''}`);
  }
  console.log(`\ndoctor: ${ok ? 'PASSED' : 'FAILED'}`);
}
process.exit(ok ? 0 : 1);
