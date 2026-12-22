// No retries. A test that passes on a retry is a failing test: the retry hides the flake
// until it fails for a member. Found in:
//   - a test runner's config (vitest, playwright, jest, stryker, vite): `retry:` or `retries:`
//     with any value but 0
//   - a test file: `{ retry: 3 }` on a test, `.retries(2)`, `describe.configure({ retries: 2 })`
//   - a package.json script: `--retry=2`, `--retries 1`
//   - a verify step's command in harness.config.json
//   - Python: `@pytest.mark.flaky(reruns=2)`, `--reruns 2` in a command or pytest's config
//   - Dart and Flutter: `@Retry(2)`, `retry: 2` in a test or dart_test.yaml
// `// harness-allow: <reason>` on the line or the line above records a person's decision.
import { isTestFile } from './tests-scan.mjs';

const RUNNER_CONFIG = /(^|\/)(vitest|playwright|jest|stryker|vite)(\.[\w-]+)*\.config\.[cm]?[jt]s$/;
// Any value but a plain 0 or a boolean: `retries: process.env.CI ? 2 : 0` retries on CI;
// `retry: true` is a dev-server proxy's, not a test runner's.
const CONFIG_OPTION = /\b(retry|retries)\s*:\s*(?!(0|true|false)\s*(,|}|$))\S/;
// Only where a test is declared or configured, so test data (`makeOutbox({ retries: 3 })`)
// is left alone.
const PYTHON_CONFIG = /(^|\/)(pyproject\.toml|pytest\.ini|tox\.ini|setup\.cfg)$/;
const DART_CONFIG = /(^|\/)dart_test\.yaml$/;
const PYTHON_OPTION = /@(pytest\.mark\.)?flaky\b/;
const PYTHON_SETTING = /--reruns(=|\s+|['"],\s*['"])[1-9]|^\s*reruns\s*=\s*['"]?[1-9]/;
const DART_OPTION = /^\s*@Retry\(\s*[1-9]|(^|[,(\s])retry:\s*[1-9]/;
const JEST_RETRY = /\bjest\.retryTimes\(\s*[1-9]/;
const TEST_OPTION = /\b(it|test|describe|bench)(\.\w+)*\s*\([^)]*\b(retry|retries)\s*:\s*[1-9]|\.configure\(\s*\{[^}]*\bretries\s*:\s*[1-9]|\.retries\(\s*[1-9]/;
const FLAG = /--(retr(y|ies)|reruns)(=|\s+)[1-9]/;
// A command's own retry (`curl --retry 5`) is not a test runner's.
const NOT_A_RUNNER = /^(curl|wget|aws|gh|docker|pnpm\s+(add|install|i)|npm\s+(install|i|ci))\b/;
const retriesTests = (command) =>
  command
    .split(/&&|\|\||[;|]/)
    .map((part) => part.trim().replace(/^([A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, ''))
    .some((part) => FLAG.test(part) && !NOT_A_RUNNER.test(part));
const ALLOW = /harness-allow:\s*\S/;
const COMMENT = /^\s*(\/\/|\/?\*|#)/;

export const RETRIES_MESSAGE =
  'A test that passes on a retry is a failing test: the retry hides the flake until it fails for a user. ' +
  'Remove the retry and fix the cause (a race, a shared fixture, a timeout under load). ' +
  'If a person has decided it stays, the line above it records why: // harness-allow: <reason> (# in Python and YAML)';

export function isRunnerConfig(path) {
  return RUNNER_CONFIG.test(path) || PYTHON_CONFIG.test(path) || DART_CONFIG.test(path);
}

// What a retry looks like in this file, or null when the file can hold none.
function retryPatterns(file, config) {
  if (RUNNER_CONFIG.test(file)) return [CONFIG_OPTION];
  if (PYTHON_CONFIG.test(file)) return [PYTHON_SETTING];
  if (DART_CONFIG.test(file)) return [DART_OPTION];
  if (!isTestFile(file, config)) return null;
  if (file.endsWith('.py')) return [PYTHON_OPTION];
  if (file.endsWith('.dart')) return [DART_OPTION];
  if (file.endsWith('.php')) return null;
  return [TEST_OPTION, JEST_RETRY];
}

function matches(source, patterns) {
  const lines = source.split('\n');
  const found = [];
  lines.forEach((line, index) => {
    if (COMMENT.test(line) || !patterns.some((pattern) => pattern.test(line))) return;
    if (ALLOW.test(line) || ALLOW.test(lines[index - 1] ?? '')) return;
    found.push({ line: index + 1, text: line.trim() });
  });
  return found;
}

// `files` is a list of paths; `read(path)` gives a file's content (working tree or staged).
// `commands` are the verify steps' command strings.
export function retryProblems(files, read, config, commands = []) {
  const problems = [];
  for (const file of files) {
    const patterns = retryPatterns(file, config);
    if (patterns) {
      for (const hit of matches(read(file), patterns)) problems.push(`  ${file}:${hit.line}  ${hit.text}`);
    } else if (/(^|\/)package\.json$/.test(file)) {
      let scripts = {};
      try {
        scripts = JSON.parse(read(file)).scripts ?? {};
      } catch {
        // An unreadable package.json is the package manager's error to report.
      }
      for (const [name, command] of Object.entries(scripts)) {
        if (typeof command === 'string' && retriesTests(command)) problems.push(`  ${file}: "${name}": ${command}`);
      }
    }
  }
  for (const command of commands) {
    if (typeof command === 'string' && retriesTests(command)) problems.push(`  harness.config.json: ${command}`);
  }
  return problems;
}
