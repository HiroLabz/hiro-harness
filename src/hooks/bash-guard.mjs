#!/usr/bin/env node
// Claude Code hook, PreToolUse on Bash: refuses the commands that would step around the
// workflow, and names the command to run instead. Exit 2 blocks; the reason on stderr goes
// to the agent.
//
// Refused:
//   - `git commit --no-verify` / `-n`, `git push --no-verify`: they skip the git hooks
//   - changing core.hooksPath: it switches the git hooks off
//   - creating or renaming a branch to a name outside <type>/<ISSUE-ID>-<slug>
//   - `gh pr create`: a PR is opened with the `pr` script, which checks it first
//   - verify's `--allow-drop`: lowering the test baseline is a person's decision
//   - `verdict record` from any agent but independent-verifier, and a commit or push by it
//   - a commit that carries the `E2E-Not-Needed:` trailer: waiving the e2e spec rule is too
//
// The command is read the way the shell runs it (lib/shell.mjs), so a quoted mention, a
// commit message or a heredoc body that only names one of these goes through. The
// argument of `bash -c` and `eval` does run, so it is read as a command as well.
//
// Client-side only: another harness or a person's own terminal skips it. The git hooks and
// CI hold the same rules.
//
// By hand:
//   echo '{"tool_input":{"command":"git commit --no-verify -m x"}}' \
//     | pnpm exec hiro-harness hook bash-guard; echo "exit=$?"
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { hasHarness, loadConfig, script } from '../lib/config.mjs';
import { logDecision } from '../lib/decisions.mjs';
import { repoRoot } from '../lib/git.mjs';
import { E2E_WAIVER } from '../lib/e2e-coverage.mjs';
import { VERIFIER } from '../lib/verdict.mjs';
import { branchProblem, isProtected } from '../lib/rules.mjs';
import { gitInvocation, parseCommands } from '../lib/shell.mjs';

let payload = {};
try {
  payload = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}
const command = payload.tool_input?.command;
if (typeof command !== 'string') process.exit(0);

const root = repoRoot(payload.cwd ?? process.cwd());
if (!hasHarness(root)) process.exit(0);
const config = loadConfig(root);

const HOOKS_REASON =
  'The git hooks check the branch name and the commit message. Fix what the hook reports; do not skip it.';

// The word after the first of `flags`, or null.
function valueAfter(args, flags) {
  const index = args.findIndex((arg) => flags.includes(arg));
  return index >= 0 ? (args[index + 1] ?? null) : null;
}

// A short-flag cluster that contains `flag` before any flag that takes a value:
// `-n`, `-an`, but not the `n` inside `-m n`.
function hasShortFlag(args, flag, valueFlags) {
  return args.some((arg) => {
    if (!/^-[A-Za-z]+$/.test(arg)) return false;
    for (const letter of arg.slice(1)) {
      if (letter === flag) return true;
      if (valueFlags.includes(letter)) return false;
    }
    return false;
  });
}

function newBranchName({ sub, args }) {
  if (sub === 'checkout') return valueAfter(args, ['-b', '-B']);
  if (sub === 'switch') return valueAfter(args, ['-c', '-C', '--create', '--force-create']);
  if (sub === 'worktree' && args[0] === 'add') return valueAfter(args, ['-b', '-B']);
  if (sub === 'branch') {
    const flags = args.filter((arg) => arg.startsWith('-'));
    const names = args.filter((arg) => !arg.startsWith('-'));
    const renaming = flags.some((flag) => /^(-m|-M|--move|-c|-C|--copy)$/.test(flag));
    if (renaming) return names.at(-1) ?? null;
    // Any other flag lists, deletes or configures; none creates.
    const creating = flags.every((flag) => /^(-f|--force|-t|--track|--no-track)$/.test(flag));
    return creating ? (names[0] ?? null) : null;
  }
  return null;
}

const SHELLS = /(^|\/)(bash|sh|zsh|dash)$/;

function problemWith(words) {
  // `bash -c '<command>'` and `eval` run their argument, so it is judged as a command too.
  const wrapped = SHELLS.test(words[0]) ? valueAfter(words, ['-c', '-lc', '-ic']) : words[0] === 'eval' ? words.slice(1).join(' ') : null;
  if (wrapped) {
    for (const inner of parseCommands(wrapped)) {
      const problem = problemWith(inner);
      if (problem) return problem;
    }
  }

  if (words.includes('--allow-drop') && words.some((word) => /verify|hiro-harness/.test(word))) {
    return `Lowering the test baseline is a person's decision. Stop, and report the test counts and the reason; a person runs \`${script(config, 'verify', '--allow-drop "<reason>"')}\` if they agree.`;
  }

  const recording = words.some((word, index) => word === 'verdict' && words[index + 1] === 'record') && words.some((word) => /hiro-harness/.test(word));
  // agent_id is only present inside a subagent, so a session started as that agent is refused too.
  if (recording && !(payload.agent_id && payload.agent_type === VERIFIER)) {
    return `Only a fresh \`${VERIFIER}\` subagent records a verdict: an author's own does not count. Spawn it with the acceptance criteria, the base branch and the head SHA.`;
  }

  if (/(^|\/)gh$/.test(words[0])) {
    const rest = words.slice(1).filter((word, index, all) => !word.startsWith('-') && !/^(-R|--repo)$/.test(all[index - 1] ?? ''));
    if (rest[0] === 'pr' && rest[1] === 'create') {
      return `Open the PR with \`${script(config, 'pr', '--title "<type>(<scope>): <summary>" --body-file <file>')}\`. It checks that a full verify passed the pushed tree and adds the verify output to the body. Fill the body in from .github/pull_request_template.md first. A promotion between protected branches uses \`${script(config, 'promote', '--from <branch> --to <branch>')}\`.`;
    }
    return null;
  }

  const invocation = gitInvocation(words);
  if (!invocation) return null;
  const { sub, args, configs } = invocation;
  if (payload.agent_type === VERIFIER && ['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'am', 'reset'].includes(sub)) {
    return 'The independent verifier never changes the code it judges. Report the problem as a finding.';
  }

  if (configs.some((entry) => /^core\.hookspath=/i.test(entry))) return `Do not override core.hooksPath. ${HOOKS_REASON}`;
  if (sub === 'config') {
    const key = args.findIndex((arg) => /^core\.hookspath$/i.test(arg));
    const reading = args.some((arg) => /^--get/.test(arg)) || (key >= 0 && key === args.length - 1 && !args.includes('--unset'));
    if (key >= 0 && !reading) return `Do not change core.hooksPath. ${HOOKS_REASON}`;
  }
  // Without the values of -m and friends, so a message of "-n" is not read as the flag.
  const flags = args.filter((_arg, index) => !/^(-m|-F|-C|-c|-t|--message|--file|--author|--date)$/.test(args[index - 1] ?? ''));
  if (sub === 'commit' && (flags.includes('--no-verify') || hasShortFlag(flags, 'n', ['m', 'F', 'C', 'c', 't']))) {
    return `Do not commit with --no-verify. ${HOOKS_REASON}`;
  }
  if (sub === 'push' && args.includes('--no-verify')) return `Do not push with --no-verify. ${HOOKS_REASON}`;
  if (sub === 'commit' && waivesE2e(args)) return WAIVER_REASON;

  const name = newBranchName(invocation);
  // A name the parser couldn't resolve is left for the pre-commit hook.
  if (name && !name.includes('$') && !isProtected(name, config)) return branchProblem(name, config);
  return null;
}

const WAIVER_REASON =
  `A commit with the \`${E2E_WAIVER}:\` trailer waives the rule that app changes come with e2e spec changes. ` +
  'That is a person\'s decision. Write or update the spec instead; if you believe none is needed, stop and say why.';
const WAIVER = new RegExp(`${E2E_WAIVER}\\s*:`, 'i');

// The message of a commit: -m and --trailer values, or the file -F reads.
function waivesE2e(args) {
  if (args.some((arg) => WAIVER.test(arg))) return true;
  const file = args.find((_arg, index) => /^(-F|--file)$/.test(args[index - 1] ?? ''));
  if (file && file !== '-') {
    const path = isAbsolute(file) ? file : join(payload.cwd ?? process.cwd(), file);
    try {
      return existsSync(path) && WAIVER.test(readFileSync(path, 'utf8'));
    } catch {
      return false;
    }
  }
  return false;
}

// A heredoc body is not part of the parsed words, so a commit that reads its message from
// one is judged on the raw text.
const committing = parseCommands(command).some((words) => gitInvocation(words)?.sub === 'commit');
if (committing && WAIVER.test(command)) {
  logDecision(root, { source: 'bash-guard', decision: 'refused', reason: WAIVER_REASON });
  console.error(`Refused: ${WAIVER_REASON}`);
  process.exit(2);
}

for (const words of parseCommands(command)) {
  const problem = problemWith(words);
  if (problem) {
    logDecision(root, { source: 'bash-guard', decision: 'refused', reason: problem });
    console.error(`Refused: ${problem}`);
    process.exit(2);
  }
}
process.exit(0);
