// The comments rule, on added lines only so adopting it never fails on old code: no TODO,
// FIXME, XXX or HACK left in a comment, and no comment that switches a check off for the
// next line (coverage ignores, @ts-ignore, eslint-disable, and in Python `# noqa`, `# type: ignore`,
// `# pragma: no cover`). Work that isn't done is an issue, not a comment; a line a check
// can't judge is a test or a type to fix. `// harness-allow: <reason>` (`#` in Python) on
// the line or the line above records a person's exception.
const JS = /\.(?:[cm]?[jt]sx?)$/;
const PY = /\.pyi?$/;
const JS_MARKER = /(?:\/\/|\/\*|^\s*\*).*?\b(TODO|FIXME|XXX|HACK)\b|(istanbul ignore|c8 ignore|v8 ignore|@ts-ignore|eslint-disable|biome-ignore)/;
const PY_MARKER = /#.*?\b(TODO|FIXME|XXX|HACK)\b|#\s*(noqa\b|type:\s*ignore|pragma:\s*no\s*cover|pyright:\s*ignore|ty:\s*ignore|mypy:\s*ignore)/;
const ALLOW = /harness-allow:\s*\S/;

function markerFor(file) {
  if (JS.test(file)) return JS_MARKER;
  if (PY.test(file)) return PY_MARKER;
  return null;
}

export function commentProblems(added, readFile) {
  const problems = [];
  for (const [file, lines] of added) {
    const marker = markerFor(file);
    if (!marker) continue;
    let source;
    try {
      source = readFile(file).split('\n');
    } catch {
      continue; // gone from the working tree since the diff: nothing to judge
    }
    for (const number of [...lines].sort((a, b) => a - b)) {
      const text = source[number - 1] ?? '';
      const match = marker.exec(text);
      if (!match) continue;
      if (ALLOW.test(text) || ALLOW.test(source[number - 2] ?? '')) continue;
      problems.push({ file, line: number, marker: match[1] ?? match[2], text: text.trim() });
    }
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
