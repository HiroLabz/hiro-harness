#!/usr/bin/env node
// `hiro-harness report [--days 30]`: what the hooks and gates refused in this checkout,
// grouped by mistake, most frequent first. A group seen twice or more is listed as worth a
// check: AGENTS.md, "Same mistake twice? Add a check".
import { decisionKey, readDecisions } from './lib/decisions.mjs';
import { repoRoot } from './lib/git.mjs';

const args = process.argv.slice(2);
const daysIndex = args.indexOf('--days');
const days = daysIndex >= 0 ? Number(args[daysIndex + 1]) : 30;
if (!Number.isFinite(days) || days <= 0) {
  console.error('report: --days needs a positive number.');
  process.exit(1);
}
const root = repoRoot(process.cwd());
if (!root) {
  console.error('report: not inside a git checkout.');
  process.exit(1);
}
const since = Date.now() - days * 24 * 60 * 60 * 1000;
const rows = readDecisions(root).filter((row) => Date.parse(row.time) >= since);
const groups = new Map();
for (const row of rows) {
  const key = decisionKey(row);
  const group = groups.get(key) ?? { ...row, count: 0, last: row.time };
  group.count++;
  group.last = row.time;
  groups.set(key, group);
}
const sorted = [...groups.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
const line = (group) => `  ${String(group.count).padStart(4)}  ${group.source} ${group.decision}: ${group.reason.length > 140 ? `${group.reason.slice(0, 139)}…` : group.reason}`;

console.log(`hiro-harness report: the last ${days} days, ${rows.length} decisions in this checkout`);
if (rows.length === 0) process.exit(0);
const repeated = sorted.filter((group) => group.count > 1);
const once = sorted.filter((group) => group.count === 1);
if (repeated.length > 0) {
  console.log(`\nRepeated, worth a check (AGENTS.md "Same mistake twice? Add a check"):\n${repeated.map(line).join('\n')}`);
}
if (once.length > 0) console.log(`\nOnce:\n${once.map(line).join('\n')}`);
