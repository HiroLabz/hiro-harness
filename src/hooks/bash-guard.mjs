#!/usr/bin/env node
// Claude Code hook, PreToolUse on Bash: refuses the commands that would step around the
// workflow, and names the command to run instead. Exit 2 blocks; the reason on stderr goes
// to the agent.
//
// Refused:
//   - `git commit --no-verify` / `-n`, `git push --no-verify`, `git merge --no-verify`, and
//     any abbreviation git accepts (`--no-verif`): they skip the git hooks
//   - changing, unsetting or injecting core.hooksPath (`git config`, `git -c`,
//     `--config-env`, GIT_CONFIG_KEY_n): it switches the git hooks off
//   - LEFTHOOK=0, LEFTHOOK_EXCLUDE and `lefthook uninstall`: the same, for lefthook
//   - writing harness.baseline.json, the verify record (<git-dir>/harness/last-*), the
//     recorded verdict or the hooks in .githooks/ from the shell: a redirect, tee, cp, mv, rm, chmod, sed -i
//   - creating or renaming a branch to a name outside <type>/<ISSUE-ID>-<slug>
//   - `gh pr create`: a PR is opened with the `pr` script, which checks it first
//   - verify's `--allow-drop`: lowering the test baseline is a person's decision
//   - `verdict record` from any agent but independent-verifier, and a commit or push by it
//   - a commit that carries the `E2E-Not-Needed:` trailer: waiving the e2e spec rule is too
//
// The command is read the way the shell runs it (lib/shell.mjs), so a quoted mention, a
// commit message or a heredoc body that only names one of these goes through. The
// argument of `bash -c` and `eval` does run, so it is read as a command as well, and so do
// the commands behind `if`, `!`, `timeout 60` or `xargs`.
//
// A tripwire, not a guarantee: a script file, `node -e` or a pipe into `sh` still gets
// through, and another harness or a person's own terminal skips it. The git hooks and CI
// hold the same rules.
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
// `--no-verify` and every abbreviation of it git accepts.
const isNoVerify = (arg) => arg.length >= '--no-v'.length && '--no-verify'.startsWith(arg);
// A long option and every abbreviation of it git accepts (`--unset-a` for `--unset-all`).
const abbreviates = (arg, option, shortest) => arg.length >= shortest && option.startsWith(arg);
const HOOKS_PATH = /core\.hookspath/i;

// What a shell command writes to: its redirect targets, and the file operands of the
// programs that change files. `cp` and `install` write only their last operand; `mv` also
// removes its sources.
const WRITERS = new Set(['rm', 'chmod', 'chown', 'truncate', 'tee', 'touch', 'unlink', 'shred', 'mv', 'cp', 'install', 'ln', 'rsync', 'dd']);
function writtenPaths(words) {
  const targets = [...(words.redirects ?? [])];
  const name = (words[0] ?? '').split('/').at(-1);
  const operands = words.slice(1).filter((word) => !word.startsWith('-'));
  if (name === 'dd') targets.push(...words.filter((word) => word.startsWith('of=')).map((word) => word.slice(3)));
  else if (['cp', 'install', 'ln', 'rsync', 'mv'].includes(name) && words.some((word, index) => /^(-t|--target-directory)$/.test(words[index - 1] ?? '') || word.startsWith('--target-directory='))) {
    // `cp -t <dir> <files>` writes into <dir>.
    const index = words.findIndex((word) => /^(-t|--target-directory)$/.test(word));
    targets.push(index >= 0 ? words[index + 1] : words.find((word) => word.startsWith('--target-directory=')).split('=')[1]);
    if (name === 'mv') targets.push(...operands);
  } else if (['cp', 'install', 'ln', 'rsync'].includes(name)) targets.push(...operands.slice(-1));
  else if (WRITERS.has(name)) targets.push(...operands);
  // sed -i, -i.bak, -Ei, --in-place[=…]; perl -i, -pi, -pi.bak (not -Mstrict or -I<dir>).
  else if (['sed', 'perl'].includes(name) && words.some((word) => /^-[nrEspel0aF]*i/.test(word) || word.startsWith('--in-place'))) {
    targets.push(...operands);
  }
  return targets;
}

function protectedWrite(words) {
  for (const target of writtenPaths(words)) {
    if (/(^|\/)harness\.baseline\.json$/.test(target)) {
      return `harness.baseline.json is written by \`${script(config, 'verify')}\`, never by hand: it records the test drops and screenshot exemptions a person decided. Test counts are compared with the base branch, so adding tests needs nothing here. If tests were removed, restore them or stop and report the numbers: lowering the bar is a person's decision.`;
    }
    if (/(^|\.git|\$\(\))\/(.+\/)?harness\/last-/.test(target)) {
      return `Do not write the verify record by hand. A run that passed writes it: \`${script(config, 'verify:changed')}\`.`;
    }
    if (/(^|\.git|\$\(\))\/(.+\/)?harness\/verdict\.json$/.test(target)) {
      return `Do not write the verdict by hand. A fresh \`${VERIFIER}\` subagent records it with \`hiro-harness verdict record\`.`;
    }
    if (/(^|\/)\.githooks(\/|$)/.test(target)) {
      return `Do not change the git hooks in .githooks/: they check the branch, the commit message and what the commit carries. Fix what they report.`;
    }
  }
  return null;
}

function problemWith(words) {
  // `bash -c '<command>'` and `eval` run their argument, so it is judged as a command too.
  const shellFlag = words.slice(1).find((word) => /^-[a-z]*c[a-z]*$/.test(word));
  const wrapped = SHELLS.test(words[0]) && shellFlag ? valueAfter(words, [shellFlag]) : words[0] === 'eval' ? words.slice(1).join(' ') : null;
  if (wrapped) {
    for (const inner of parseCommands(wrapped)) {
      const problem = problemWith(inner);
      if (problem) return problem;
    }
  }

  // GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath … sets it for one command; `export`
  // sets it for the rest of the shell.
  const assignments = [...(words.env ?? []), ...(words[0] === 'export' ? words.slice(1) : [])];
  if (assignments.some((word) => /^GIT_CONFIG_\w*=/.test(word) && HOOKS_PATH.test(word))) {
    return `Do not override core.hooksPath. ${HOOKS_REASON}`;
  }

  const written = protectedWrite(words);
  if (written) return written;

  if (assignments.some((word) => /^LEFTHOOK(_EXCLUDE)?=/.test(word))) {
    return `Do not switch lefthook's hooks off with LEFTHOOK or LEFTHOOK_EXCLUDE. ${HOOKS_REASON}`;
  }
  if (words.some((word) => /(^|\/)lefthook$/.test(word)) && words.includes('uninstall')) {
    return `Do not uninstall lefthook's git hooks. ${HOOKS_REASON}`;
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
    // `git config <key>` and `git config get <key>` read; a value after the key, an unset
    // in either syntax, or an edit writes.
    const writing =
      args.some((arg) => abbreviates(arg, '--unset', 5) || abbreviates(arg, '--unset-all', 8) || abbreviates(arg, '--replace-all', 4) || arg === '--add') ||
      ['set', 'unset'].includes(args[0]) ||
      (key >= 0 && args.slice(key + 1).some((arg) => !arg.startsWith('-')) && !args.some((arg) => /^--get/.test(arg)) && args[0] !== 'get');
    if (key >= 0 && writing) return `Do not change core.hooksPath. ${HOOKS_REASON}`;
    // An editor on the config file can change core.hooksPath where no guard sees it.
    if (args[0] === 'edit' || args.some((arg) => arg === '-e' || abbreviates(arg, '--edit', 4))) {
      return `Do not edit the git config by hand: it holds core.hooksPath. ${HOOKS_REASON}`;
    }
    const section = args.findIndex((arg) => abbreviates(arg, '--remove-section', 4) || abbreviates(arg, '--rename-section', 5) || /^(remove|rename)-section$/.test(arg));
    if (section >= 0 && /^core$/i.test(args[section + 1] ?? '')) return `Do not remove the core section: it holds core.hooksPath. ${HOOKS_REASON}`;
  }
  // Without the values of -m and friends, so a message of "-n" is not read as the flag.
  // A short-flag cluster ending in m, F, C, c or t (`-am`) takes the next word as its value too.
  const flags = args.filter((_arg, index) => !/^(-[A-Za-z]*[mFCct]|--message|--file|--author|--date)$/.test(args[index - 1] ?? ''));
  if (sub === 'commit' && (flags.some(isNoVerify) || hasShortFlag(flags, 'n', ['m', 'F', 'C', 'c', 't']))) {
    return `Do not commit with --no-verify. ${HOOKS_REASON}`;
  }
  if (sub === 'push' && flags.some(isNoVerify)) return `Do not push with --no-verify. ${HOOKS_REASON}`;
  if (sub === 'merge' && flags.some(isNoVerify)) return `Do not merge with --no-verify. ${HOOKS_REASON}`;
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
