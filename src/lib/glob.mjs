// Path globs with no dependencies: `**` spans folders, `*` and `?` stay inside one, `{a,b}`
// alternates. A glob with no `/` matches a file's name in any folder (`package.json`,
// `.env*`, `*.md`), the way .gitignore reads it.
const cache = new Map();

export function globToRegExp(glob) {
  if (cache.has(glob)) return cache.get(glob);
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (ch === '*') source += '[^/]*';
    else if (ch === '?') source += '[^/]';
    else if (ch === '{') {
      const close = glob.indexOf('}', i);
      if (close < 0) source += '\\{';
      else {
        source += `(?:${glob.slice(i + 1, close).split(',').map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
        i = close;
      }
    } else source += ch.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  const regex = new RegExp(glob.includes('/') ? `^${source}$` : `(?:^|/)${source}$`);
  cache.set(glob, regex);
  return regex;
}

export const matchesAny = (path, globs = []) => globs.some((glob) => globToRegExp(glob).test(path));
