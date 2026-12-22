#!/usr/bin/env node
// `hiro-harness report [--days 30] [--json]`: the evidence the correct method starts from.
//
//   1. what the hooks and gates refused in this checkout, grouped by mistake, repeats first
//      (AGENTS.md, "Same mistake twice? Add a check")
//   2. from git: reverts and fix-ups, and the files fixed more than once in the window
//   3. the rules nothing but a reviewer enforces: rows of AGENTS.md's "Rules and what
//      enforces them" table with no enforcer, and lines tagged [review] in docs/agents/standards
//      or docs/standards
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { decisionKey, readDecisions } from './lib/decisions.mjs';
import { git, repoRoot } from './lib/git.mjs';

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

// --- 1. refusals ---------------------------------------------------------------------------
const since = Date.now() - days * 24 * 60 * 60 * 1000;
const rows = readDecisions(root).filter((row) => Date.parse(row.time) >= since);
const groups = new Map();
for (const row of rows) {
  const key = decisionKey(row);
  const group = groups.get(key) ?? { source: row.source, decision: row.decision, reason: row.reason, count: 0, last: row.time };
  group.count++;
  group.last = row.time;
  groups.set(key, group);
}
const sorted = [...groups.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));

// --- 2. git history ------------------------------------------------------------------------
const CORRECTION = /^revert\b|^Revert "|\bfixup!|\bsquash!|\b(again|actually|properly|for real|really|forgot|missed|oops)\b/i;
const log = git(root, ['log', `--since=${days}.days`, '--no-merges', '--format=%x1e%h%x09%s', '--name-only']).out;
const commits = log
  .split('\x1e')
  .filter(Boolean)
  .map((chunk) => {
    const [head, ...names] = chunk.split('\n').filter(Boolean);
    const [sha, subject = ''] = head.split('\t');
    return { sha, subject, files: names };
  });
const corrections = commits.filter((commit) => CORRECTION.test(commit.subject)).map(({ sha, subject }) => ({ sha, subject }));
const fixCount = new Map();
for (const commit of commits.filter((item) => /^fix(\(|:|!)/i.test(item.subject))) {
  for (const file of commit.files) {
    const entry = fixCount.get(file) ?? { file, count: 0, commits: [] };
    entry.count++;
    entry.commits.push(commit.sha);
    fixCount.set(file, entry);
  }
}
const fixedOften = [...fixCount.values()].filter((entry) => entry.count > 1).sort((a, b) => b.count - a.count).slice(0, 15);

// --- 3. rules only a reviewer enforces -------------------------------------------------------
function rulesTable() {
  const path = join(root, 'AGENTS.md');
  if (!existsSync(path)) return { present: false, unenforced: [] };
  const lines = readFileSync(path, 'utf8').split('\n');
  const start = lines.findIndex((line) => /^##\s+Rules and what enforces them\s*$/i.test(line));
  if (start < 0) return { present: false, unenforced: [] };
  const unenforced = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2 || /^:?-+:?$/.test(cells[0]) || /^rule$/i.test(cells[0])) continue;
    if (/^(|-|—|none|nothing|review|\[review\]|a reviewer|todo)$/i.test(cells[1])) unenforced.push(cells[0]);
  }
  return { present: true, unenforced };
}
function reviewTagged() {
  const found = [];
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.md')) {
        readFileSync(path, 'utf8')
          .split('\n')
          .forEach((line, index) => {
            // A rule is a list item or a bold statement carrying the tag; a table row or a
            // sentence that explains the tag is not one.
            if (/\[review\]/i.test(line) && /^\s*([-*]\s|\*\*)/.test(line) && !/^\s*\|/.test(line)) found.push({ file: relative(root, path), line: index + 1, text: line.replace(/^\s*[-*]\s*/, '').replace(/\s*`?\[review\]`?\s*/i, ' ').trim() });
          });
      }
    }
  };
  for (const dir of ['docs/agents/standards', 'docs/standards']) if (existsSync(join(root, dir))) walk(join(root, dir));
  return found;
}
const table = rulesTable();
const tagged = reviewTagged();

if (args.includes('--json')) {
  console.log(JSON.stringify({ days, decisions: rows.length, groups: sorted, corrections, fixedOften, rulesTable: table, reviewTagged: tagged }, null, 2));
  process.exit(0);
}

const out = [];
const clip = (text) => (text.length > 140 ? `${text.slice(0, 139)}…` : text);
const line = (group) => `  ${String(group.count).padStart(4)}  ${group.source} ${group.decision}: ${clip(group.reason)}`;
out.push(`hiro-harness report: the last ${days} days, ${rows.length} decisions in this checkout, ${commits.length} commits`);
const repeated = sorted.filter((group) => group.count > 1);
const once = sorted.filter((group) => group.count === 1);
if (repeated.length > 0) out.push(`\nRepeated, worth a check (AGENTS.md "Same mistake twice? Add a check"):\n${repeated.map(line).join('\n')}`);
if (once.length > 0) out.push(`\nOnce:\n${once.map(line).join('\n')}`);
if (corrections.length > 0) out.push(`\nReverts and fix-ups (read the diff: is it the same correction as another?):\n${corrections.slice(0, 20).map((item) => `  ${item.sha}  ${clip(item.subject)}`).join('\n')}`);
if (fixedOften.length > 0) out.push(`\nFiles fixed more than once (fix commits):\n${fixedOften.map((item) => `  ${String(item.count).padStart(4)}  ${item.file}  (${item.commits.join(' ')})`).join('\n')}`);
if (table.unenforced.length > 0) out.push(`\nRules in AGENTS.md with nothing enforcing them:\n${table.unenforced.map((rule) => `  - ${clip(rule)}`).join('\n')}`);
if (tagged.length > 0) {
  const shown = tagged.slice(0, 12).map((item) => `  ${item.file}:${item.line}  ${clip(item.text)}`).join('\n');
  out.push(`\nRules only a reviewer checks ([review] in the standards docs, ${tagged.length}):\n${shown}${tagged.length > 12 ? `\n  ... and ${tagged.length - 12} more (--json lists all)` : ''}`);
}
if (rows.length + corrections.length + fixedOften.length + table.unenforced.length + tagged.length === 0) out.push('\nNothing to correct in this window.');
else out.push('\nThe correct method in the engineering skill turns each repeat into a check that refuses it. A [review] rule that a reviewer had to point out twice is a repeat.');
console.log(out.join('\n'));
