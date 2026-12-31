// The independent verdict: an agent that did not write the change compared the base with
// the head, and recorded PASS, PASS+NOTES or FAIL. It is tied to the exact tree, like a
// verify pass. Docs, tests and check settings may change after it, and so may files that only
// a merge from the base branch changed (needsVerdict).
//   <git-dir>/harness/verdict.json   (per worktree, never committed)
//
// The bash guard lets only the independent-verifier subagent record one. That holds for a
// Claude Code session that plays by its hooks; it is not a defence against someone writing
// the file by hand. A person reads the report in the pull request.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { script } from './config.mjs';
import { changedBetween, fingerprint, git, headSha, stateDir } from './git.mjs';
import { matchesAny } from './glob.mjs';

export const VERIFIER = 'independent-verifier';
export const RESULTS = ['PASS', 'PASS+NOTES', 'FAIL'];
export const HEADING = 'Independent verification';
const SECTIONS = ['Criteria', 'Old behavior', 'New behavior', 'Findings'];

export function reportProblems(result, report) {
  const problems = [];
  for (const heading of SECTIONS) {
    const match = new RegExp(`^## ${heading}[ \\t]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(report);
    const text = (match?.[1] ?? '').trim();
    const least = heading === 'Findings' ? 4 : 10;
    if (text.length < least || /^<.*>$/.test(text)) problems.push(`The report needs a filled "## ${heading}" section.`);
    if (heading === 'Criteria' && text) {
      const lines = text.split('\n').filter((line) => /^\s*[-*]\s/.test(line));
      if (lines.length === 0 || lines.some((line) => !/:\s*(PASS|FAIL)\b/.test(line))) problems.push('Each criterion is a list item ending in ": PASS" or ": FAIL".');
      else if (result !== 'FAIL' && lines.some((line) => /:\s*FAIL\b/.test(line))) problems.push(`A criterion is FAIL, so the result cannot be ${result}.`);
    }
  }
  return problems;
}

export function mergeBase(root, config) {
  for (const ref of [`origin/${config.branches.base}`, config.branches.base]) {
    const found = git(root, ['merge-base', 'HEAD', ref]);
    if (found.ok && found.out) return found.out;
  }
  return '';
}

export function recordVerdict(root, config, { result, report }) {
  const verdict = { result, report: report.trim(), fingerprint: fingerprint(root), head: headSha(root), base: mergeBase(root, config), at: new Date().toISOString() };
  writeFileSync(join(stateDir(root), 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`);
  return verdict;
}

export function readVerdict(root) {
  const file = join(stateDir(root) ?? '', 'verdict.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Which of the files changed since a verdict need a new one. `was` and `now` are each a commit
// or tree with the merge base it had. A file the branch had not touched then and does not
// touch now came in from the base branch, where its own pull request was checked.
export function needsVerdict(root, config, files, was, now) {
  const keep = [...config.verify.docsOnly, ...(config.review.keepVerdict ?? [])];
  const at = (tree, file) => git(root, ['rev-parse', '--verify', '-q', `${tree}:${file}`]).out;
  const same = ({ tree, base }, file) => Boolean(base) && at(tree, file) === at(base, file);
  return files.filter((file) => !matchesAny(file, keep) && !(same(was, file) && same(now, file)));
}

const few = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;

export function docsOnlyBranch(root, config) {
  const base = mergeBase(root, config);
  if (!base) return false;
  const changed = git(root, ['diff', '--name-only', base, 'HEAD']).out.split('\n').filter(Boolean);
  return changed.length > 0 && changed.every((file) => matchesAny(file, config.verify.docsOnly));
}

// CI's reading of the section in a pull request's body, or null. CI has no recorded verdict,
// so this holds what the repository can show: the verdict names a commit of this pull
// request, with the code of its head, and "only docs" is true. It cannot show who wrote it.
export function sectionProblem(root, config, body, { head, base }) {
  const visible = body.replace(/\r/g, '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const section = new RegExp(`^## ${HEADING}\\s+(?:\\*\\*PASS(?:\\+NOTES)?\\*\\* on ([0-9a-f]{40})\\b|Not applicable: this branch changes only docs)`, 'm').exec(visible);
  if (!section) return `The body has no passing "## ${HEADING}" section. Open the PR with the \`pr\` script, which writes it.`;
  const sha = section[1];
  const refresh = 'Get a fresh verdict, then run the `pr` script with `--update <number>`. The workflow needs `edited` in its pull_request types to see the new body.';
  const others = (from) => {
    const diff = git(root, ['diff', '--name-only', '--no-renames', '-z', from, head]);
    return diff.ok ? diff.out.split('\0').filter(Boolean) : null;
  };
  if (!sha) {
    const from = git(root, ['merge-base', head, base]);
    const changed = from.ok ? others(from.out)?.filter((file) => !matchesAny(file, config.verify.docsOnly)) : null;
    if (!changed) return `"Only docs" could not be checked against ${base}. Check out the full history (fetch-depth: 0).`;
    return changed.length > 0 ? `The body says this branch changes only docs, and it changes more than docs: ${few(changed)}. ${refresh}` : null;
  }
  const ancestor = (of) => git(root, ['merge-base', '--is-ancestor', sha, of]).ok;
  if (!ancestor(head) || ancestor(base)) return `The independent verdict is on ${sha.slice(0, 9)}, which is not a commit of this pull request. ${refresh}`;
  const since = others(sha);
  if (!since) return `The verdict's commit ${sha.slice(0, 9)} could not be compared with the head.`;
  const from = (of) => ({ tree: of, base: git(root, ['merge-base', of, base]).out });
  const changed = needsVerdict(root, config, since, from(sha), from(head));
  return changed.length > 0 ? `The independent verdict is on ${sha.slice(0, 9)}, and the code changed after it: ${few(changed)}. ${refresh}` : null;
}

// What stands between this tree and a pull request, or null.
export function verdictProblem(root, config) {
  if (!config.review?.independentVerdict || docsOnlyBranch(root, config)) return null;
  const how = 'Spawn a fresh `independent-verifier` agent (.claude/skills/engineering/SKILL.md, "Independent verification").';
  const verdict = readVerdict(root);
  if (!verdict) return `No independent verdict is recorded. ${how}`;
  const now = fingerprint(root);
  if (!verdict.fingerprint || !now) return `The independent verdict could not be compared with this tree. ${how}`;
  const since = verdict.fingerprint === now ? [] : changedBetween(root, verdict.fingerprint, now);
  const changed = needsVerdict(root, config, since, { tree: verdict.fingerprint, base: verdict.base }, { tree: now, base: mergeBase(root, config) });
  const onlyThis = `Ask for a check of what changed since ${String(verdict.head).slice(0, 9)}, not of the whole branch again.`;
  if (changed.length > 0) return `The independent verdict is for another tree (${String(verdict.head).slice(0, 9)}). The code changed after it: ${few(changed)}. ${onlyThis} ${how}`;
  if (verdict.result === 'FAIL') return `The independent verdict is FAIL. Fix what it found, run \`${script(config, 'verify:changed')}\`, then: ${how}`;
  if (!RESULTS.includes(verdict.result)) return `The recorded verdict is not valid. ${how}`;
  return null;
}

export function verdictSection(root, config) {
  if (!config.review?.independentVerdict) return null;
  if (docsOnlyBranch(root, config)) return `## ${HEADING}\n\nNot applicable: this branch changes only docs.`;
  const verdict = readVerdict(root);
  // Headings one level down, so the report stays inside this section.
  const report = verdict.report.replace(/^## /gm, '### ');
  return `## ${HEADING}\n\n**${verdict.result}** on ${verdict.head}, compared with ${verdict.base || 'the base'}.\n\n${report}`;
}
