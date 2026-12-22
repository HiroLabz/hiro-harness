#!/usr/bin/env node
// The one entry point of the hiro-harness package. `hiro-harness --help` lists the commands.
import { readFileSync } from 'node:fs';

const COMMANDS = {
  install: ['../src/install.mjs', 'install [dir] [--yes] [--dry-run] [--preset P] [--pm M] [--base B] [--hooks H] [--package SPEC] [--issue CU-86abc123] [--setup auto|claude] [--no-install]', 'add the harness to an app: detect, ask, add the dependency, init, doctor'],
  init: ['../src/init.mjs', 'init [dir] [--dry-run] [--preset nextjs|react-vite|node|react-native|library|flutter|dart|php|python] [--pm pnpm|npm|yarn|bun] [--base <branch>] [--hooks auto|githooks|lefthook|integrate|none]', 'write the project files, or refresh them after an upgrade'],
  doctor: ['../src/doctor.mjs', 'doctor [--json]', 'check that the harness works in this checkout; every problem with its fix'],
  verify: ['../src/verify.mjs', 'verify [--changed [--base REF]|--staged|--fast] [--check] [--keep-going] [--allow-drop "<reason>"]', 'the gate'],
  pr: ['../src/pr.mjs', 'pr --title "<type>(<scope>): <summary>" --body-file <file> [--draft] [--dry-run] | pr --update <number>', 'open or refresh the pull request, with its proof'],
  promote: ['../src/promote.mjs', 'promote --from <branch> --to <branch> [--dry-run]', 'open the pull request that promotes one protected branch to the next'],
  verdict: ['../src/verdict.mjs', 'verdict record --result PASS|PASS+NOTES|FAIL --report <file> | verdict show | verdict section', "the independent verifier's verdict on this tree"],
  audit: ['../src/audit.mjs', 'audit [--lockfile FILE] [--severity moderate|high|critical]', 'no dependency with a known HIGH or CRITICAL vulnerability (osv-scanner); a verify step'],
  bundle: ['../src/bundle.mjs', 'bundle --dir <build output> [--max-chunk KB] [--max-total KB]', 'the built JavaScript stays under its gzipped ceilings; a verify step after the build'],
  'check-pr': ['../src/check-pr.mjs', 'check-pr', "CI's check of a pull request (PR_TITLE, PR_HEAD_REF, PR_BASE_REF)"],
  report: ['../src/report.mjs', 'report [--days 30] [--json]', 'what the hooks refused, the reverts and fix-ups, and the rules nothing enforces'],
  'blast-radius': ['../src/blast-radius.mjs', 'blast-radius [--base REF] [--json]', 'what this branch could break outside its diff: removed exports, routes, env vars, stored data, and who uses them here and in the related repos'],
  setup: ['../src/setup.mjs', 'setup', 'switch the git hooks on (older prepare scripts)'],
  'git-hook': ['../src/hooks/git-hook.mjs', 'git-hook <pre-commit|commit-msg|pre-push> [args]', 'a git hook'],
};
const HOOKS = {
  'session-start': ['../src/hooks/stop-verify.mjs', '--session-start'],
  'user-prompt': ['../src/hooks/stop-verify.mjs', '--user-prompt'],
  stop: ['../src/hooks/stop-verify.mjs'],
  'subagent-stop': ['../src/hooks/stop-verify.mjs', '--subagent'],
  'bash-guard': ['../src/hooks/bash-guard.mjs'],
  'edit-guard': ['../src/hooks/edit-guard.mjs'],
};

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const usage = () =>
  `hiro-harness ${version}\n\n${Object.values(COMMANDS)
    .map(([, line, what]) => `  hiro-harness ${line}\n      ${what}`)
    .join('\n')}\n  hiro-harness hook <${Object.keys(HOOKS).join('|')}>\n      a Claude Code hook`;

const [command, ...rest] = process.argv.slice(2);
if (command === '--version' || command === '-v') {
  console.log(version);
  process.exit(0);
}
if (!command || command === '--help' || command === '-h' || command === 'help') {
  console.log(usage());
  process.exit(command ? 0 : 1);
}
if (COMMANDS[command] && (rest.includes('--help') || rest.includes('-h'))) {
  console.log(`usage: hiro-harness ${COMMANDS[command][1]}\n\n${COMMANDS[command][2]}`);
  process.exit(0);
}

let target = COMMANDS[command]?.[0];
let args = rest;
if (command === 'hook' && HOOKS[rest[0]]) [target, ...args] = HOOKS[rest[0]];
if (!target) {
  console.error(`hiro-harness: unknown command "${[command, ...rest].join(' ')}".\n\n${usage()}`);
  process.exit(1);
}
// Each command is a script that reads its own arguments from process.argv.
process.argv = [process.argv[0], process.argv[1], ...args];
await import(target);
