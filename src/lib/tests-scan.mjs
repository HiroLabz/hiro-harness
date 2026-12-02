// Static facts about the project's tests, read from the files and never from a runner, so
// they hold for jest, vitest, node:test, Playwright and pytest alike:
//   - how many test files and test cases there are (the ratchet: may rise, never fall)
//   - which tests are skipped or focused without a recorded reason
//   - which Playwright specs never capture a screenshot
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';

const CASE = /(?:^|[^\w.$])(?:it|test)(?:\.(?:each|concurrent|failing|only|skip)\b[^(`]*)?\s*[(`]/g;
const SKIP = /\b(?:describe|it|test)\.(?:skip|only|todo)\b|(?:^|[^\w.$])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/;
// pytest: a test is a `def test…` function or method; a skip is a skip/skipif/xfail mark,
// a `pytest.skip(` call or a unittest skip decorator.
const PY_CASE = /^[ \t]*(?:async[ \t]+)?def[ \t]+test\w*[ \t]*\(/gm;
const PY_SKIP = /@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(|@unittest\.(?:skip|skipIf|skipUnless|expectedFailure)\b/;
const isPython = (path) => /\.py$/.test(path ?? '');
const countCases = (source, path) => (source.match(isPython(path) ? PY_CASE : CASE) ?? []).length;
// `// harness-allow: <reason>` (`# harness-allow: <reason>` in Python) on the same line or
// the line above records why.
const ALLOW = /harness-allow:\s*\S/;

// `// harness-allow-no-screenshot: <reason>` anywhere in a spec records why it has none.
const NO_SCREENSHOT = /harness-allow-no-screenshot:\s*\S/;
// `// harness-allow-no-axe: <reason>` records why a spec that shows a screen runs no axe check.
const NO_AXE = /harness-allow-no-axe:\s*\S/;

export function isBrowserSpec(path, config) {
  return new RegExp(config.e2e.specPattern).test(path);
}

export const isVendored = (path) => /(^|\/)(node_modules|\.venv|\.next|\.claude\/skills)\//.test(path);

export function isTestFile(path, config) {
  return new RegExp(config.tests.filePattern).test(path);
}

// Skip or focus markers in a piece of test source that carry no recorded reason. The path
// picks the language: a .py file is read as pytest, anything else as JavaScript.
export function unexplainedSkips(source, path) {
  const skip = isPython(path) ? PY_SKIP : SKIP;
  const lines = source.split('\n');
  const found = [];
  lines.forEach((line, index) => {
    if (skip.test(line) && !ALLOW.test(line) && !ALLOW.test(lines[index - 1] ?? '')) {
      found.push({ line: index + 1, text: line.trim() });
    }
  });
  return found;
}

export function scanTests(root, config) {
  const listed = git(root, ['ls-files', '-co', '--exclude-standard', '-z']);
  // Installed packages carry their own tests, and a missing .gitignore line must not count them.
  const files = listed.out.split('\0').filter((path) => path && !isVendored(path) && (isTestFile(path, config) || isBrowserSpec(path, config)));
  const capture = new RegExp(config.e2e.screenshotPattern);
  const axe = new RegExp(config.e2e.axePattern);
  let testCases = 0;
  let testFiles = 0;
  let browserSpecs = 0;
  const skips = [];
  const withoutScreenshot = [];
  const withoutAxe = [];
  for (const file of files) {
    const absolute = join(root, file);
    if (!existsSync(absolute)) continue; // deleted, not yet staged
    const source = readFileSync(absolute, 'utf8');
    if (isBrowserSpec(file, config)) {
      browserSpecs++;
      if (!capture.test(source) && !NO_SCREENSHOT.test(source)) withoutScreenshot.push(file);
      // A spec that shows a screen checks it for accessibility at the same moment.
      if (capture.test(source) && !axe.test(source) && !NO_AXE.test(source)) withoutAxe.push(file);
    }
    if (!isTestFile(file, config)) continue;
    testFiles++;
    testCases += countCases(source, file);
    for (const skip of unexplainedSkips(source, file)) skips.push({ file, ...skip });
  }
  return { testFiles, testCases, skips, browserSpecs, withoutScreenshot, withoutAxe };
}

// The test counts in a commit, read from git's objects: one `ls-tree` and one batched
// `cat-file`, never a process per file. This is the ratchet's bar: the counts where this
// branch left its base.
export function scanTestsAt(root, config, ref) {
  const listed = spawnSync('git', ['ls-tree', '-r', '-z', '--full-tree', ref], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (listed.status !== 0) return null;
  const blobs = [];
  for (const entry of listed.stdout.split('\0')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (match && !isVendored(match[2]) && isTestFile(match[2], config)) blobs.push({ blob: match[1], path: match[2] });
  }
  if (blobs.length === 0) return { testFiles: 0, testCases: 0 };
  const batch = spawnSync('git', ['cat-file', '--batch'], { cwd: root, input: `${blobs.map((entry) => entry.blob).join('\n')}\n`, maxBuffer: 1024 * 1024 * 1024 });
  if (batch.status !== 0) return null;
  const out = batch.stdout;
  let testCases = 0;
  let offset = 0;
  for (let n = 0; n < blobs.length; n++) {
    const newline = out.indexOf(0x0a, offset);
    const size = Number(out.subarray(offset, newline).toString('utf8').split(' ')[2]);
    const source = out.subarray(newline + 1, newline + 1 + size).toString('utf8');
    testCases += countCases(source, blobs[n].path);
    offset = newline + 1 + size + 1;
  }
  return { testFiles: blobs.length, testCases };
}
