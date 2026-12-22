// Reads a test runner's output for the two facts verify reports: which tests failed, and
// how many ran. Vitest, jest, node:test, Playwright, pytest, dart test, flutter test, PHPUnit
// and Pest, from their default reporters; anything else gets the last lines of its output
// instead of names, and "unknown" for the count.

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI colour codes
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const plain = (output) => output.replace(ANSI, '');

// The names of the failing tests, in order, without repeats. Read only from output that is
// a test run's: a lint tool's `× This variable is unused.` is not a test.
export function failedTests(output) {
  const names = [];
  const add = (name) => {
    const trimmed = name.trim();
    if (trimmed && !names.includes(trimmed)) names.push(trimmed);
  };
  const lines = plain(output).split('\n');
  // Vitest's summary: " FAIL  test/x.test.ts > suite > name".
  for (const line of lines) {
    const match = /^\s*FAIL\s+(\S.*?)\s*$/.exec(line);
    if (match && match[1].includes(' > ')) add(match[1]);
  }
  // Vitest without its FAIL list: "   × name 5001ms" (or ✗), when the run's summary is there.
  if (names.length === 0 && /^\s*Tests\s+\d/m.test(plain(output))) {
    for (const line of lines) {
      const match = /^\s*[×✗]\s+(.+?)(\s+\d+ms)?\s*$/.exec(line);
      if (match) add(match[1]);
    }
  }
  // Playwright: "  1) [android] › e2e/log.spec.ts:12:3 › title".
  for (const line of lines) {
    const match = /^\s*\d+\)\s+(\[[^\]]+\]\s+›\s+.+?)\s*$/.exec(line);
    if (match) add(match[1]);
  }
  // jest: "  ● suite › name", when its summary is there (it prints ● for console output too).
  if (/^Tests:\s+.*\d+ total/m.test(plain(output))) {
    for (const line of lines) {
      const match = /^\s*●\s+(.+?)\s*$/.exec(line);
      if (match && !/^(Console|Validation (Error|Warning))/.test(match[1])) add(match[1]);
    }
  }
  // node:test: "✖ name (1.2ms)", or "not ok 3 - name" in TAP.
  if (/^\s*(?:ℹ|#) tests \d+/m.test(plain(output))) {
    for (const line of lines) {
      const match = /^\s*✖\s+(.+?)\s+\([\d.]+ms\)/.exec(line) ?? /^\s*not ok \d+ - (.+?)\s*$/.exec(line);
      if (match) add(match[1]);
    }
  }
  for (const line of lines) {
    const match =
      // pytest: "FAILED tests/test_a.py::test_b - assert 1 == 2".
      /^(?:FAILED|ERROR)\s+(\S+\.py(?:::.+?)?)(?:\s+-\s.*)?$/.exec(line) ??
      // dart and flutter: "00:01 +0 -1: test/a_test.dart: name [E]"; on GitHub, "❌ name (failed)".
      /^\d+:\d+ \+\d+.*?: (.+?) \[E\]\s*$/.exec(line) ??
      /^(?:::group::)?❌ (.+?) \(failed\)\s*$/.exec(line) ??
      // PHPUnit: "1) Tests\\ATest::testB". Pest: "   FAILED  Tests\\Unit\\ATest > it adds".
      /^\d+\) ([\w\\]+::\S.*?)\s*$/.exec(line) ??
      /^\s*FAILED\s+(\S+ > .+?)\s*$/.exec(line);
    if (match) add(match[1]);
  }
  return names;
}

// How many tests ran: a number, 0 when the runner said it found none, or null when the
// output doesn't say.
// Skipped tests did not run, so they don't count.
export function testsRun(output) {
  const text = plain(output);
  const sum = (part, words) => [...part.matchAll(new RegExp(`(\\d+) (?:${words})\\b`, 'g'))].reduce((total, match) => total + Number(match[1]), 0);
  // Several packages in one step print several summaries.
  const all = (pattern, count) => {
    const found = [...text.matchAll(pattern)].map(count);
    return found.length > 0 ? found.reduce((a, b) => a + b, 0) : null;
  };
  const counts = [
    // Vitest: "      Tests  2 failed | 10 passed (12)".
    all(/^\s*Tests\s+[^:\n]*?\((\d+)\)\s*$/gm, (match) => Number(match[1])),
    // jest: "Tests:       1 failed, 2 passed, 3 total".
    all(/^Tests:\s+(.*\d+ total)/gm, (match) => sum(match[1], 'passed|failed')),
    // Pest: "  Tests:    1 failed, 2 passed (3 assertions)".
    all(/^\s*Tests:\s+(.*)\(\d+ assertions?\)/gm, (match) => sum(match[1], 'passed|failed|risky|warnings?|deprecated|notices?')),
    // PHPUnit: "OK (3 tests, 5 assertions)", or "Tests: 3, Assertions: 5, Failures: 1, Skipped: 1."
    all(/^OK \((\d+) tests?, /gm, (match) => Number(match[1])),
    all(/^Tests: (\d+), Assertions: \d+(.*)$/gm, (match) => Number(match[1]) - Number(/Skipped: (\d+)/.exec(match[2])?.[1] ?? 0)),
    // node:test: "ℹ tests 12" (spec) or "# tests 12" (TAP), and how many of them it skipped.
    all(/^\s*(?:ℹ|#) tests (\d+)(?:\s+(?:ℹ|#) \w+ \d+)*?\s+(?:ℹ|#) skipped (\d+)/gm, (match) => Number(match[1]) - Number(match[2])),
    // pytest: "==== 1 failed, 2 passed in 0.12s ====", without the bars under -q.
    all(/^(?:=+ )?((?:\d+ [a-z]+(?:, )?)+) in [\d.]+s\b/gm, (match) => sum(match[1], 'passed|failed|errors?|xfailed|xpassed')),
    // dart test and flutter test: the last "00:01 +3 ~1 -1: ..." line; on GitHub, "3 tests passed, 1 failed".
    dartRun(text),
    all(/(?:^|\s|:)(\d+) tests? passed(?:, (\d+) failed)?/gm, (match) => Number(match[1]) + Number(match[2] ?? 0)),
  ].filter((count) => count !== null);
  if (counts.length > 0) return counts.reduce((a, b) => a + b, 0);
  // Playwright: "  3 passed (20s)", "  1 failed", "  2 skipped".
  const playwright = all(/^\s*(\d+) (?:passed|failed|flaky)\b/gm, (match) => Number(match[1]));
  if (playwright !== null) return playwright;
  return /No test files found|No tests found|no tests ran|No tests were found|No tests executed/i.test(text) ? 0 : null;
}

// One count per run: a run ends with "All tests passed!", "Some tests failed." or a count
// that starts again.
function dartRun(text) {
  const ends = [...text.matchAll(/^\d+:\d+ \+(\d+)(?: ~\d+)?(?: -(\d+))?: (?:All tests passed!|All tests skipped\.|Some tests failed\.)/gm)];
  return ends.length > 0 ? ends.reduce((total, match) => total + Number(match[1]) + Number(match[2] ?? 0), 0) : null;
}

// The block verify prints for a failed step: its failing tests, or its last lines. Names
// are looked for when the step runs tests (`expect: "tests"`) or its output is a test
// run's.
export function failureBlock(output, { tail = 100, tests = false } = {}) {
  const looksLikeTests = tests || /^\s*(Test Files|Tests)\s+\d|^\s*Running \d+ tests? using/m.test(plain(output)) || testsRun(output) !== null;
  const names = looksLikeTests ? failedTests(output) : [];
  if (names.length > 0) {
    return `  ${names.length} failing test${names.length === 1 ? '' : 's'}:\n${names.map((name) => `    ${name}`).join('\n')}`;
  }
  const last = plain(output).trimEnd().split('\n').slice(-tail).join('\n');
  return last ? `  The last lines of its output:\n${last}` : '  It printed nothing.';
}
