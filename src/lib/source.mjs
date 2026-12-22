// The project's files as git sees them, and the facts about source files that several
// checks share: which files are source, and how many lines of code a file holds.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';
import { languageOf } from './languages.mjs';
import { isVendored } from './tests-scan.mjs';

// Code a person or an agent writes, in any language the harness knows: not a generated file
// and not an installed package.
export function isSource(path) {
  const language = languageOf(path);
  return Boolean(language) && !language.generated?.test(path) && !isVendored(path);
}
// JavaScript and TypeScript only, for the checks that parse them.
export const isScript = (path) => isSource(path) && /\.[cm]?[jt]sx?$/.test(path);

// Tracked and untracked files that .gitignore keeps, which still exist on disk.
export function projectFiles(root) {
  return git(root, ['ls-files', '-co', '--exclude-standard', '-z'])
    .out.split('\0')
    .filter((path) => path && !path.endsWith('/') && existsSync(join(root, path)))
    .sort();
}

export const readSource = (root) => (file) => readFileSync(join(root, file), 'utf8');

// Lines of code: not blank, and not only a comment. A line that holds code and a comment
// counts. Comment markers inside strings are rare enough in a line count not to matter. A
// Python docstring counts: it is a string, not a comment. The path picks the comment style.
export function codeLines(source, path = 'x.ts') {
  const { hash = false, block = false } = languageOf(path) ?? { block: true };
  let count = 0;
  let inBlock = false;
  for (const raw of source.split('\n')) {
    let line = raw.trim();
    if (inBlock) {
      const close = line.indexOf('*/');
      if (close < 0) continue;
      inBlock = false;
      line = line.slice(close + 2).trim();
    }
    while (block && line.startsWith('/*')) {
      const close = line.indexOf('*/', 2);
      if (close < 0) {
        inBlock = true;
        line = '';
        break;
      }
      line = line.slice(close + 2).trim();
    }
    // `#[Attribute]` is PHP code.
    const comment = (block && line.startsWith('//')) || (hash && /^#(?!\[)/.test(line));
    if (line && !comment) count++;
  }
  return count;
}
