// Changed-line coverage: every statement and branch this branch added must have run under
// the tests. Read from the istanbul JSON report (coverage-final.json), which vitest
// (coverage.reporter: ['json']), jest (coverageReporters: ['json']), c8 and nyc all write.
// A file the report doesn't list isn't judged: the project's coverage include decides that.
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

function relativeTo(root, path) {
  const absolute = isAbsolute(path) ? path : join(root, path);
  const real = existsSync(absolute) ? realpathSync(absolute) : absolute;
  return relative(realpathSync(root), real).split('\\').join('/');
}

const touches = (lines, start, end) => {
  for (let line = start; line <= end; line++) if (lines.has(line)) return true;
  return false;
};

export function uncoveredChangedLines(report, added, root) {
  const found = [];
  for (const [key, entry] of Object.entries(report)) {
    const file = relativeTo(root, entry.path ?? key);
    const lines = added.get(file);
    if (!lines) continue;
    for (const [id, location] of Object.entries(entry.statementMap ?? {})) {
      if ((entry.s?.[id] ?? 0) === 0 && touches(lines, location.start.line, location.end.line)) {
        found.push({ file, line: location.start.line, kind: 'statement' });
      }
    }
    for (const [id, branch] of Object.entries(entry.branchMap ?? {})) {
      const line = branch.loc?.start?.line ?? branch.line;
      const arms = entry.b?.[id] ?? [];
      if (line && lines.has(line) && arms.some((count) => count === 0)) found.push({ file, line, kind: 'branch' });
    }
  }
  const unique = new Map(found.map((item) => [`${item.file}:${item.line}:${item.kind}`, item]));
  return [...unique.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
