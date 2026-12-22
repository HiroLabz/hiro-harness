#!/usr/bin/env node
// Opens the pull request, with its proof attached.
//
//   hiro-harness pr --title "<type>(<scope>): <summary>" --body-file <file> [--base <branch>] [--draft] [--dry-run]
//   hiro-harness pr --update <number>      after a push: replace the PR's Verification
//                                           section with the proof for the new head
//
// Refuses unless all of this holds, naming each problem:
//   - a full verify passed this exact tree, which is clean and pushed (lib/pr-check.mjs)
//   - the PR targets the base branch in harness.config.json
//   - the title follows the commit convention: it becomes the squash commit
//   - the body names the ClickUp task, every acceptance criterion is ticked with the
//     evidence of how it was checked (`- [x] <criterion> — <evidence>`), the
//     "Blast radius" section names the fact the change is safe because of (or says None),
//     and the "AI review" section says what the review found
//   - with pr.requireTestSteps on and a feat or fix commit on the branch: a "Test steps"
//     section with numbered steps a person can follow in the running app
//   - with e2e.requireScreenshots on: the "Screenshots" section lists at least one image
//     that exists in this checkout, so a Playwright run really produced it
// Then it appends a "Verification" section with verify's summary lines and the commit they
// passed on, and runs `gh pr create`. --dry-run prints the body and stops.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, script } from './lib/config.mjs';
import { baseRef, changedFiles, mergeBase, userVisibleCommits } from './lib/changes.mjs';
import { FEATURES_DIR } from './lib/feature-map.mjs';
import { coveringPass, currentBranch, fingerprint, repoRoot } from './lib/git.mjs';
import { matchesAny } from './lib/glob.mjs';
import { logDecision } from './lib/decisions.mjs';
import { prProblems } from './lib/pr-check.mjs';
import { verdictProblem, verdictSection } from './lib/verdict.mjs';
import { headerProblems, issueIdFromBranch } from './lib/rules.mjs';

const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const root = repoRoot(process.cwd());
if (!root) {
  console.error('Not inside a git checkout.');
  process.exit(1);
}
const config = loadConfig(root);
const title = option('--title');
const bodyFile = option('--body-file');
const base = option('--base') ?? config.branches.base;
const branch = currentBranch(root);
const issue = issueIdFromBranch(branch, config);

// The text under a "## <heading>" up to the next heading, with HTML comments removed.
function section(body, heading) {
  const lines = body.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const start = lines.findIndex((line) => new RegExp(`^##\\s+${heading}\\s*$`, 'i').test(line));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

const problems = prProblems(root, config);
const unverified = verdictProblem(root, config);
if (unverified) problems.push(unverified);
const warnings = [];
const updating = args.includes('--update');
const number = option('--update');
if (updating && !/^\d+$/.test(number ?? '')) {
  console.error('Refused: --update needs the pull request number: pr --update <number>.');
  process.exit(1);
}

function verificationFor(pass) {
  return [
    '## Verification',
    '',
    `\`${script(config, pass.mode === 'changed' ? 'verify:changed' : 'verify')}\` passed on ${pass.summary.head}:`,
    '',
    '```',
    ...pass.summary.lines,
    '```',
  ].join('\n');
}
const INDEPENDENT = /^##\s+Independent verification\s*$[\s\S]*?(?=^##\s|(?![\s\S]))/m;
const VERIFICATION = /^##\s+Verification\s*$[\s\S]*?(?=^##\s|(?![\s\S]))/m;

if (updating) {
  const pass = coveringPass(root, fingerprint(root), config.verify.docsOnly, matchesAny);
  if (problems.length > 0 || !pass?.summary) {
    if (!pass?.summary && problems.every((problem) => !problem.startsWith('No verify'))) problems.push(`The record of the last verify run is missing. Run \`${script(config, 'verify:changed')}\`, then try again.`);
    console.error(`Refused: this pull request can't be updated yet.\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
    process.exit(1);
  }
  const viewed = spawnSync('gh', ['pr', 'view', number, '--json', 'body,headRefName,headRefOid'], { cwd: root, encoding: 'utf8' });
  let pr = null;
  try {
    pr = JSON.parse(viewed.stdout ?? '');
  } catch {
    // Reported below.
  }
  if (viewed.status !== 0 || !pr) {
    console.error(`Refused: \`gh pr view ${number}\` failed: ${(viewed.stderr ?? '').trim() || 'is gh installed and signed in (gh auth status)?'}`);
    process.exit(1);
  }
  // The proof is this checkout's: it goes only on this branch's pull request, at this head.
  if (pr.headRefName !== branch) {
    console.error(`Refused: #${number} is the pull request for ${pr.headRefName}, not ${branch}. Check the number.`);
    process.exit(1);
  }
  if (pr.headRefOid !== pass.summary.head) {
    console.error(`Refused: #${number}'s head is ${pr.headRefOid}, and the verify pass is for ${pass.summary.head}. Push, then update.`);
    process.exit(1);
  }
  const current = String(pr.body ?? '').replace(/\n+$/, '');
  const put = (text, pattern, section) => (pattern.test(text) ? text.replace(pattern, () => `${section}\n\n`).trimEnd() : `${text.trimEnd()}\n\n${section}`);
  const independent = verdictSection(root, config);
  const next = put(independent ? put(current, INDEPENDENT, independent) : current, VERIFICATION, verificationFor(pass));
  const file = join(mkdtempSync(join(tmpdir(), 'harness-pr-')), 'body.md');
  writeFileSync(file, `${next}\n`);
  const edited = spawnSync('gh', ['pr', 'edit', number, '--body-file', file], { cwd: root, stdio: 'inherit' });
  if (edited.status !== 0) process.exit(edited.status ?? 1);
  console.log(`Updated the Verification section of #${number} for ${pass.summary.head}.`);
  process.exit(0);
}

if (base !== config.branches.base) {
  problems.push(`A ${config.branches.types.join(' or ')} branch targets ${config.branches.base}, not ${base}. Promotion to the other branches goes through the release flow.`);
}

if (!title) problems.push('Give the PR a title: --title "<type>(<scope>): <summary>".');
else problems.push(...headerProblems(title, config).map((problem) => `Title: ${problem}`));

let body = '';
if (!bodyFile) {
  problems.push('Give the PR a body: copy .github/pull_request_template.md, fill it in, and pass it with --body-file <file>.');
} else {
  try {
    body = readFileSync(bodyFile, 'utf8');
  } catch {
    problems.push(`Cannot read the body file ${bodyFile}.`);
  }
}
if (body) {
  if (issue && !body.includes(issue)) problems.push(`The body does not name the ClickUp task ${issue}. Start it with "Closes ${issue}".`);
  const criteria = section(body, 'Acceptance criteria');
  const boxes = (criteria ?? '').split('\n').filter((line) => /^\s*[-*]\s+\[[ xX]\]/.test(line));
  const open = boxes.filter((line) => /\[ \]/.test(line));
  if (boxes.length === 0) {
    problems.push('The body needs an "## Acceptance criteria" section listing each criterion from the ClickUp task as a checkbox.');
  } else if (open.length > 0) {
    problems.push(`${open.length} acceptance criteria are not ticked. Check each one in the running app, say how beside it, and tick it. If one can't be met, the work is not done.`);
  } else {
    // Each ticked criterion says how it was checked, after " — ", " - " or ": ".
    for (const line of boxes) {
      const text = line.replace(/^\s*[-*]\s+\[[xX]\]\s*/, '');
      const split = /^(.+?)(?:\s+[—–-]\s+|:\s+)(.+)$/.exec(text);
      const criterion = (split?.[1] ?? text).trim();
      const evidence = (split?.[2] ?? '').trim();
      if (evidence.length < 10 || /<how it was checked>|^<.*>$/.test(evidence)) {
        problems.push(`Acceptance criterion "${criterion}" has no evidence. Write how it was checked after " — ": the steps, and what it left behind (a row, a file, a screenshot).`);
      }
    }
  }
  // The blast-radius method's result. Templates written before 0.5.0 call it "Affected
  // boundaries", where "None" was a fine answer: that heading still passes on any answer,
  // with a nudge to rename it.
  const blast = section(body, 'Blast radius');
  const legacy = blast === null ? section(body, 'Affected boundaries') : null;
  if (blast === null && legacy === null) {
    problems.push('The body needs a "## Blast radius" section: what this could break outside its own diff. Follow the blast-radius method (engineering skill), then write "Safe because: <the one fact> — <how it was proven, or unproven>", or "None: <why>" for a change that reaches nothing outside its feature.');
  } else if (blast === null) {
    if (!legacy.replace(/<[^>\n]*>/g, '').trim()) problems.push('The "## Affected boundaries" section is empty. Rename it "## Blast radius", follow the blast-radius method (engineering skill), and write "Safe because: <the one fact> — <how it was proven, or unproven>", or "None: <why>".');
    else warnings.push('The body uses "## Affected boundaries"; the harness now calls it "## Blast radius" and expects a "Safe because:" line in it. Rename the heading in .github/pull_request_template.md.');
  } else {
    // One line, "Safe because: <fact> — <proof>" or "None: <why>", bold or in a list. The
    // fact itself must be words, not a placeholder (<the one fact>) or dots.
    const answer = blast
      .split('\n')
      .map((line) => /^[ \t]*(?:[-*][ \t]+)?(?:\*\*|__)?(safe because|none)[ \t]*(?::(?:\*\*|__)?|(?:\*\*|__)?[ \t]+[—–-])[ \t]*(.*)$/i.exec(line))
      .find(Boolean);
    const fact = (answer?.[2] ?? '').replace(/<[^>\n]*>/g, '').split(/[ \t]+[—–-][ \t]+/)[0];
    const words = fact.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!blast.replace(/<[^>\n]*>/g, '').trim()) {
      problems.push('The "## Blast radius" section is empty. Follow the blast-radius method (engineering skill) and write "Safe because: <the one fact> — <how it was proven, or unproven>", or "None: <why>".');
    } else if (!answer || words.length < 2) {
      problems.push('The "## Blast radius" section needs a "Safe because: <the one fact> — <how it was proven, or unproven>" line, or "None: <why>" for a change that reaches nothing outside its feature, with the fact or the reason written out on that line.');
    } else if (/^safe because$/i.test(answer[1])) {
      // The proof is what a reviewer can't redo from the PR alone, so its absence is named.
      const proof = (answer[2] ?? '').replace(/<[^>\n]*>/g, '').split(/[ \t]+[—–-][ \t]+/).slice(1).join(' — ').trim();
      if (!proof) warnings.push('The "Safe because" line gives no proof. Add " — <the test, the command and its output>" (`hiro-harness blast-radius` lists what to check), or " — unproven" so the reviewer knows.');
      else if (/^unproven\b/i.test(proof)) warnings.push('The blast radius is unproven. A reviewer will have to check it by hand: a small test or script that calls the real code would prove it.');
    }
  }
  // pr.requireTestSteps: a branch that changes what a user sees says how a person sees it.
  if (config.pr?.requireTestSteps) {
    const since = mergeBase(root, baseRef(root, { ...config, branches: { ...config.branches, base } }));
    if (userVisibleCommits(root, since).length > 0) {
      const steps = (section(body, 'Test steps') ?? '').replace(/<[^>\n]*>/g, '');
      if (!/^[ \t]*1\.[ \t]+[\p{L}\p{N}`"]/mu.test(steps)) {
        const dir = config.featureMap?.dir ?? FEATURES_DIR;
        const recipes = changedFiles(root, since).filter((file) => file.startsWith(`${dir}/`) && file.endsWith('.md') && !file.endsWith('/README.md'));
        const named = recipes.length > 0 ? `: ${recipes.map((file) => file.slice(dir.length + 1)).join(', ')}` : ` in ${dir}`;
        problems.push(`The body needs a "## Test steps" section with numbered steps a person can follow in the running app to see this change work ("1. Sign in as …", "2. …"), because this branch has feat or fix commits. Name the feature recipe(s) this branch changed${named}, and follow their steps.`);
      }
    }
  }
  if (!section(body, 'AI review')) {
    problems.push('The "## AI review" section is empty. Run the AI review (/code-review in Claude Code) before a person reviews, and say what it found and what you changed.');
  }
  if (config.e2e.requireScreenshots) {
    const screenshots = section(body, 'Screenshots') ?? '';
    const listed = screenshots.match(/[\w./@-]+\.(?:png|jpe?g|webp)/gi) ?? [];
    const missing = listed.filter((path) => !existsSync(join(root, path)));
    // A change nobody can see (an API route, a migration) says so, for the reviewer to judge.
    const notApplicable = /^\s*Not applicable:\s*\S/im.test(screenshots);
    if (listed.length === 0 && !notApplicable) {
      problems.push(`The "## Screenshots" section lists no image. Run the Playwright tests, look at each screenshot under ${config.e2e.screenshotDir}/, and list them with a line on what each shows. If nothing in this change can be seen in a browser, write "Not applicable: <why>" there.`);
    } else if (missing.length > 0) {
      problems.push(`These screenshots are listed but are not in this checkout: ${missing.join(', ')}. Run the Playwright tests again, or fix the paths.`);
    }
  }
  if (config.review?.independentVerdict && /^##\s+Independent verification\s*$/im.test(body)) {
    problems.push('Remove your own "## Independent verification" section: this command writes it from the recorded verdict.');
  }
  if (/^##\s+Verification\s*$/im.test(body)) {
    problems.push('Remove your own "## Verification" section: this command writes it from the recorded verify run.');
  }
}

if (problems.length > 0) {
  for (const problem of problems) logDecision(root, { source: 'pr', decision: 'refused', reason: problem.split('\n')[0] });
  console.error(`Refused: this pull request is not ready.\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  process.exit(1);
}

for (const warning of warnings) console.error(`Note: ${warning}`);

const pass = coveringPass(root, fingerprint(root), config.verify.docsOnly, matchesAny);
if (!pass?.summary) {
  console.error(`Refused: the record of the last verify run is missing. Run \`${script(config, 'verify')}\`, then try again.`);
  process.exit(1);
}
const verification = verificationFor(pass);
const independent = verdictSection(root, config);
const finalBody = `${[body.trimEnd(), independent, verification].filter(Boolean).join('\n\n')}\n`;

if (args.includes('--dry-run')) {
  console.log(finalBody);
  process.exit(0);
}

const file = join(mkdtempSync(join(tmpdir(), 'harness-pr-')), 'body.md');
writeFileSync(file, finalBody);
const ghArgs = ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body-file', file];
if (args.includes('--draft')) ghArgs.push('--draft');
const created = spawnSync('gh', ghArgs, { cwd: root, stdio: 'inherit' });
if (created.status !== 0) process.exit(created.status ?? 1);
console.log(`\nNext: link this PR on the ClickUp task${issue ? ` ${issue}` : ''}, move the issue, and add a one-line summary of what changed.`);
