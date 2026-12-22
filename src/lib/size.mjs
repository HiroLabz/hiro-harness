// checks.maxLines: no source or test file over `limit` lines of code (blank and comment-only
// lines are not counted), so every file stays reviewable in one sitting. The files already
// over it when the check was adopted are listed in the baseline with their size: each may
// shrink and never grow, and leaves the list once it is under the limit.
import { matchesAny } from './glob.mjs';
import { codeLines, isSource } from './source.mjs';

export function maxLinesSetting(config) {
  const setting = config.checks.maxLines;
  if (!setting) return null;
  return typeof setting === 'number' ? { limit: setting, ignore: [] } : { ignore: [], ...setting };
}

// `exempt` is the baseline's maxLinesExempt (file -> lines), or undefined before adoption.
// Returns the files over the limit that the list doesn't allow, and the list as it should
// now read (shrunk files lowered, files under the limit removed).
export function maxLinesCheck(files, read, setting, exempt) {
  const adopting = exempt === undefined;
  const allowed = exempt ?? {};
  const problems = [];
  const next = {};
  for (const file of files) {
    if (!isSource(file) || matchesAny(file, setting.ignore)) continue;
    const lines = codeLines(read(file), file);
    if (lines <= setting.limit) continue;
    if (adopting) next[file] = lines;
    else if (allowed[file] === undefined) problems.push({ file, lines, allowed: setting.limit });
    else if (lines > allowed[file]) problems.push({ file, lines, allowed: allowed[file] });
    else next[file] = lines;
  }
  const changed = JSON.stringify(sorted(next)) !== JSON.stringify(sorted(allowed));
  return { problems, exempt: sorted(next), changed, adopting };
}

const sorted = (map) => Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));

export function maxLinesMessage(problems, setting) {
  const list = problems
    .map((problem) =>
      problem.allowed === setting.limit
        ? `  ${problem.file}: ${problem.lines} lines of code (the limit is ${setting.limit})`
        : `  ${problem.file}: ${problem.lines} lines of code; it was ${problem.allowed} and may not grow`,
    )
    .join('\n');
  return (
    `${list}\n\nSplit the file along a seam a reader would recognise (one module per job), or move the new code ` +
    'into a file of its own. A file that was over the limit before may shrink, never grow.'
  );
}
