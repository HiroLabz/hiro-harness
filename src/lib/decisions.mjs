// The decision log: every refusal and every blocked or failed gate, one TSV row each, in
// the git dir (per checkout, never committed):
//   <git-dir>/harness/decisions.tsv    ISO time, source, decision, reason
// `hiro-harness report` reads it. A mistake that shows up twice is the cue in AGENTS.md
// to add a check. Logging never fails the thing it logs.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './git.mjs';

const FILE = 'decisions.tsv';

export function logDecision(root, { source, decision, reason }) {
  try {
    const dir = root && stateDir(root);
    if (!dir) return;
    const line = String(reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    appendFileSync(join(dir, FILE), `${new Date().toISOString()}\t${source}\t${decision}\t${line}\n`);
  } catch {
    // A read-only git dir: the decision still stands, it just isn't recorded.
  }
}

export function readDecisions(root) {
  const dir = root && stateDir(root);
  if (!dir || !existsSync(join(dir, FILE))) return [];
  return readFileSync(join(dir, FILE), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [time, source, decision, reason = ''] = line.split('\t');
      return { time, source, decision, reason };
    });
}

// The same mistake with different details: names, numbers and paths don't make it new.
export function decisionKey({ source, decision, reason }) {
  const shape = reason
    .replace(/`[^`]*`|"[^"]*"|'[^']*'/g, '…')
    .replace(/[\w.-]*\/[\w./-]+/g, '…')
    .replace(/\d+/g, '#');
  return `${source}\t${decision}\t${shape}`;
}
