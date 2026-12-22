import { languageOf } from './languages.mjs';
import { isSource } from './source.mjs';

// The comments rule, on added lines only so adopting it never fails on old code: no TODO,
// FIXME, XXX or HACK left in a comment, and no comment that switches a check off for the
// next line (coverage ignores, @ts-ignore, eslint-disable, and in Python `# noqa`, `# type: ignore`,
// `# pragma: no cover`). Work that isn't done is an issue, not a comment; a line a check
// can't judge is a test or a type to fix. `// harness-allow: <reason>` (`#` in Python) on
// the line or the line above records a person's exception.
const ALLOW = /harness-allow:\s*\S/;

// With checks.markers "all", the markers are judged in every file (markerProblems) and
// this rule keeps only the switches on added lines.
export function commentProblems(added, readFile, { markers = true } = {}) {
  const problems = [];
  for (const [file, lines] of added) {
    const language = languageOf(file);
    if (!language) continue;
    let source;
    try {
      source = readFile(file).split('\n');
    } catch {
      continue; // gone from the working tree since the diff: nothing to judge
    }
    for (const number of [...lines].sort((a, b) => a - b)) {
      const text = source[number - 1] ?? '';
      const match = (markers ? language.todo.exec(text) : null) ?? language.off.exec(text);
      if (!match) continue;
      if (ALLOW.test(text) || ALLOW.test(source[number - 2] ?? '')) continue;
      problems.push({ file, line: number, marker: match[1], text: text.trim() });
    }
  }
  return problems;
}

// checks.markers "all": a TODO, FIXME, XXX or HACK comment in any source file.
export function markerProblems(files, readFile) {
  const problems = [];
  for (const file of files) {
    if (!isSource(file)) continue;
    const { todo } = languageOf(file);
    const source = readFile(file).split('\n');
    source.forEach((text, index) => {
      const match = todo.exec(text);
      if (!match || ALLOW.test(text) || ALLOW.test(source[index - 1] ?? '')) return;
      problems.push({ file, line: index + 1, marker: match[1], text: text.trim() });
    });
  }
  return problems;
}

export function commentsMessage(problems) {
  return (
    `${problems.map((problem) => `  ${problem.file}:${problem.line}  ${problem.marker}: ${problem.text}`).join('\n')}\n\n` +
    'Unfinished work is an issue, not a comment: finish it, or file the issue and leave the code complete. ' +
    'A comment that switches a check off is a gap: write the test or fix the type. ' +
    'A person\'s exception records why on the line above: // harness-allow: <reason> (# harness-allow: <reason> in Python)'
  );
}
