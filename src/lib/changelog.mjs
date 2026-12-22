// The changelog check (changelog.file in harness.config.json): a branch that changes what a
// user sees says so in the project's CHANGELOG.md (Keep a Changelog), in a line that names
// its issue, under "## [Unreleased]". A release moves those lines under a version.
//
//   changelogCheck(root, config, { since, added, issue })
//     { ok: true, note } or { ok: false, message }
//
// `added` is the Map<path, Set<line>> from changes.addedLines: the entry is judged on the
// lines this branch added, so an entry another branch wrote never counts for this one.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE } from './config.mjs';
import { userVisibleCommits } from './changes.mjs';

const UNRELEASED = /^##\s+\[?unreleased\]?\s*$/i;

// The 1-based line numbers under "## [Unreleased]", up to the next "## " heading.
export function unreleasedLines(text) {
  const all = text.split('\n');
  const start = all.findIndex((line) => UNRELEASED.test(line.trim()));
  if (start < 0) return null;
  const numbers = [];
  for (let index = start + 1; index < all.length && !/^##\s/.test(all[index]); index++) numbers.push(index + 1);
  return { numbers, all };
}

function example(issue) {
  return [
    `  ## [Unreleased]`,
    '',
    '  ### Fixed',
    '',
    `  - Members in Perth see their own date (${issue ?? 'CU-86abc123'})`,
  ].join('\n');
}

export function changelogCheck(root, config, { since, added, issue }) {
  const file = config.changelog?.file;
  if (!existsSync(join(root, file))) {
    return { ok: false, message: `${file} does not exist, and changelog.file in ${CONFIG_FILE} turns the changelog check on. Create it with a "# Changelog" title and a "## [Unreleased]" section (Keep a Changelog: https://keepachangelog.com), or remove changelog.file.` };
  }
  if (!since) return { ok: true, note: 'skipped (no base branch to compare with)' };
  const commits = userVisibleCommits(root, since);
  if (commits.length === 0) return { ok: true, note: 'no feat or fix commit on this branch' };

  const shown = commits.slice(0, 3).map((subject) => `"${subject}"`).join(', ') + (commits.length > 3 ? ', …' : '');
  const format = `\n\nAdd a line for the people who use the app under "## [Unreleased]", in "### Added" for a feat or "### Fixed" for a fix, ending with the issue id:\n\n${example(issue)}`;
  const section = unreleasedLines(readFileSync(join(root, file), 'utf8'));
  if (!section) {
    return { ok: false, message: `${file} has no "## [Unreleased]" section, and this branch has feat or fix commits (${shown}).${format}` };
  }
  const mine = added.get(file) ?? new Set();
  // An entry, not a blank line or a "### Fixed" heading on its own.
  const entries = section.numbers.filter((number) => mine.has(number)).map((number) => section.all[number - 1]).filter((line) => line.trim() && !/^\s*#/.test(line));
  if (entries.length === 0) {
    return { ok: false, message: `${file} has no new line under "## [Unreleased]", and this branch has feat or fix commits (${shown}).${format}` };
  }
  // RAC-9 is not named by a line that says RAC-90.
  const names = new RegExp(`(?<![A-Za-z0-9-])${(issue ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`);
  if (issue && !entries.some((line) => names.test(line))) {
    return { ok: false, message: `The lines this branch added under "## [Unreleased]" in ${file} do not name its issue ${issue}. End the entry with "(${issue})":\n\n${example(issue)}` };
  }
  return { ok: true, note: `${entries.length} new ${entries.length === 1 ? 'entry' : 'entries'} under [Unreleased]` };
}
