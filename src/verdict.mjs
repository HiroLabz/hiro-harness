// `hiro-harness verdict record --result PASS|PASS+NOTES|FAIL --report <file>` and
// `hiro-harness verdict show`. `verdict section` prints the part of a pull request's body that
// CI reads, for a tool that opens pull requests itself. See lib/verdict.mjs.
import { readFileSync } from 'node:fs';
import { loadConfig } from './lib/config.mjs';
import { logDecision } from './lib/decisions.mjs';
import { git, repoRoot } from './lib/git.mjs';
import { RESULTS, mergeBase, readVerdict, recordVerdict, reportProblems, verdictProblem, verdictSection } from './lib/verdict.mjs';

const [action, ...args] = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const root = repoRoot(process.cwd());
if (!root) {
  console.error('Not inside a git checkout.');
  process.exit(1);
}
const config = loadConfig(root);

if (action === 'show') {
  const verdict = readVerdict(root);
  if (verdict) console.log(`${verdict.result} on ${verdict.head} against ${verdict.base}, ${verdict.at}\n\n${verdict.report}`);
  const problem = verdictProblem(root, config);
  if (problem) console.error(problem);
  process.exit(problem || !verdict ? 1 : 0);
}
if (action === 'section') {
  const required = { ...config, review: { ...config.review, independentVerdict: true } };
  const problem = verdictProblem(root, required);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  console.log(verdictSection(root, required));
  process.exit(0);
}
if (action !== 'record') {
  console.error('usage: hiro-harness verdict record --result PASS|PASS+NOTES|FAIL --report <file> | verdict show | verdict section');
  process.exit(1);
}
const result = option('--result');
const problems = [];
if (!RESULTS.includes(result)) problems.push(`--result is one of ${RESULTS.join(', ')}.`);
let report = '';
try {
  report = readFileSync(option('--report') ?? '', 'utf8');
} catch {
  problems.push('Give the report with --report <file>.');
}
if (report) problems.push(...reportProblems(result, report));
if (git(root, ['status', '--porcelain']).out) problems.push('The tree has uncommitted changes: a verdict is for what the PR carries. Keep the report outside the checkout.');
if (!mergeBase(root, config)) problems.push(`No common commit with ${config.branches.base}, so there is no old behavior to compare with.`);
if (problems.length > 0) {
  console.error(`Refused: the verdict was not recorded.\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  process.exit(1);
}
const verdict = recordVerdict(root, config, { result, report });
if (result === 'FAIL') logDecision(root, { source: 'verdict', decision: 'failed', reason: report.slice(0, 300) });
console.log(`Recorded ${result} for ${verdict.head} against ${verdict.base}.`);
