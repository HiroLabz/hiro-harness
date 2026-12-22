// Reads a shell command the way the shell would run it, so a guard judges what would
// execute and never what is only mentioned.
//
// parseCommands(text) returns every simple command as a list of words, with quotes
// resolved. Each list also carries `redirects` (the files its `>`, `>>` and `&>` write) and
// `env` (the NAME=value assignments in front of it), and starts at the program that runs:
// shell keywords (`if`, `!`, `{`, `do`) and wrappers (`sudo`, `timeout 60`, `xargs -0`) are
// dropped. A quoted string is one word, so `git commit -m "gh pr create"` is a `git`
// command with four words and no `gh` command. Heredoc bodies are skipped. Commands inside
// $(...) and backticks are returned too, because they do run.
//
// Not a full shell grammar: it is enough to find a command name and its flags. Anything it
// can't resolve (a variable, a substitution) shows up in a word as `$()` or `$NAME`, and
// the guards let those through for the git hooks and CI to judge.

const HEREDOC = /^<<(-?)[ \t]*['"\\]?([A-Za-z_][A-Za-z0-9_]*)['"]?/;

// Skips heredoc bodies starting at `index` (the character after a newline).
function skipHeredocs(source, index, pending) {
  let i = index;
  for (const { tag, dash } of pending) {
    while (i < source.length) {
      const newline = source.indexOf('\n', i);
      const end = newline < 0 ? source.length : newline;
      const line = source.slice(i, end);
      i = newline < 0 ? source.length : newline + 1;
      if ((dash ? line.replace(/^\t+/, '') : line) === tag) break;
    }
  }
  return i;
}

// The index of the `)` that closes the `(` at `open`, or the end of the text.
function matchParen(source, open) {
  let depth = 0;
  let pending = [];
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      i++;
    } else if (ch === "'") {
      const close = source.indexOf("'", i + 1);
      i = close < 0 ? source.length : close;
    } else if (ch === '"') {
      i++;
      while (i < source.length && source[i] !== '"') i += source[i] === '\\' ? 2 : 1;
    } else if (ch === '<' && HEREDOC.test(source.slice(i, i + 80))) {
      const match = HEREDOC.exec(source.slice(i, i + 80));
      pending.push({ tag: match[2], dash: match[1] === '-' });
      i += match[0].length - 1;
    } else if (ch === '\n' && pending.length > 0) {
      i = skipHeredocs(source, i + 1, pending) - 1;
      pending = [];
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return source.length;
}

export function parseCommands(text) {
  const commands = [];

  function parse(source) {
    let words = [];
    let redirects = [];
    let word = null;
    let pending = [];
    let redirecting = false;
    let i = 0;

    const endWord = () => {
      if (word !== null) (redirecting ? redirects : words).push(word);
      if (word !== null) redirecting = false;
      word = null;
    };
    const endCommand = () => {
      endWord();
      if (words.length > 0 || redirects.length > 0) commands.push(withFacts(words, redirects, []));
      words = [];
      redirects = [];
      redirecting = false;
    };
    const add = (value) => {
      word = (word ?? '') + value;
    };
    // A substitution starting at `i`: parse what's inside as commands, leave a marker.
    const substitution = () => {
      if (source[i] === '`') {
        const close = source.indexOf('`', i + 1);
        const end = close < 0 ? source.length : close;
        parse(source.slice(i + 1, end));
        i = end + 1;
      } else {
        const end = matchParen(source, i + 1);
        parse(source.slice(i + 2, end));
        i = end + 1;
      }
      add('$()');
    };

    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') {
        if (source[i + 1] !== '\n') add(source[i + 1] ?? '');
        i += 2;
      } else if (ch === "'") {
        const close = source.indexOf("'", i + 1);
        const end = close < 0 ? source.length : close;
        add(source.slice(i + 1, end));
        i = end + 1;
      } else if (ch === '"') {
        add('');
        i++;
        while (i < source.length && source[i] !== '"') {
          if (source[i] === '\\') {
            add(source[i + 1] ?? '');
            i += 2;
          } else if (source[i] === '`' || (source[i] === '$' && source[i + 1] === '(')) {
            substitution();
          } else {
            add(source[i]);
            i++;
          }
        }
        i++;
      } else if (ch === '`' || (ch === '$' && source[i + 1] === '(')) {
        substitution();
      } else if (ch === '<' && source.startsWith('<<<', i)) {
        i += 3;
      } else if (ch === '<' && HEREDOC.test(source.slice(i, i + 80))) {
        const match = HEREDOC.exec(source.slice(i, i + 80));
        pending.push({ tag: match[2], dash: match[1] === '-' });
        i += match[0].length;
      } else if (ch === '\n') {
        endCommand();
        i = pending.length > 0 ? skipHeredocs(source, i + 1, pending) : i + 1;
        pending = [];
      } else if (ch === '>' || (ch === '&' && source[i + 1] === '>')) {
        // An output redirect: `>`, `>>`, `>|`, `&>`, `2>`. A leading fd number is not a word;
        // `>&2` duplicates a descriptor and writes no file.
        if (ch === '&') i++;
        if (word !== null && /^\d+$/.test(word)) word = null;
        else endWord();
        i++;
        if (source[i] === '>' || source[i] === '|') i++;
        // `>&2` and `>&-` copy or close a descriptor; `>& file` writes a file.
        if (source[i] === '&' && /[\d-]/.test(source[i + 1] ?? '')) {
          i++;
          while (/[\d-]/.test(source[i] ?? '')) i++;
        } else {
          if (source[i] === '&') i++;
          redirecting = true;
        }
      } else if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')') {
        endCommand();
        i++;
      } else if (ch === ' ' || ch === '\t') {
        endWord();
        i++;
      } else if (ch === '#' && word === null) {
        const newline = source.indexOf('\n', i);
        i = newline < 0 ? source.length : newline;
      } else {
        add(ch);
        i++;
      }
    }
    endCommand();
  }

  parse(String(text ?? ''));
  return commands.map(stripPrefix).filter((words) => words.length > 0 || words.redirects.length > 0);
}

// Shell keywords that can stand in front of a command: `if git …`, `! git …`, `do git …`.
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'time']);
// Programs that run the rest of their words as a command, and the options of theirs that
// take a value (so the value is not read as the program).
const WRAPPERS = new Map([
  ['sudo', ['-u', '-g', '-C', '-D', '-h', '-p', '-U']],
  ['command', []],
  ['exec', ['-a']],
  ['nohup', []],
  ['env', ['-u', '-C', '-S', '--unset', '--chdir', '--split-string']],
  ['nice', ['-n', '--adjustment']],
  ['timeout', ['-s', '-k', '--signal', '--kill-after']],
  ['xargs', ['-a', '-d', '-E', '-e', '-I', '-i', '-L', '-l', '-n', '-P', '-s', '--arg-file', '--delimiter', '--max-args', '--max-procs', '--replace']],
  ['stdbuf', ['-i', '-o', '-e']],
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

// Drops leading `NAME=value` assignments (kept in `env`), shell keywords and wrappers such
// as `sudo` or `timeout 60`, so words[0] is the program that runs.
function stripPrefix(words) {
  const env = [];
  let start = 0;
  while (start < words.length) {
    const word = words[start];
    if (ASSIGNMENT.test(word)) {
      env.push(word);
      start++;
    } else if (KEYWORDS.has(word)) {
      start++;
    } else if (WRAPPERS.has(word)) {
      const valued = WRAPPERS.get(word);
      start++;
      while (start < words.length && words[start].startsWith('-') && words[start] !== '--') {
        start += valued.includes(words[start]) ? 2 : 1;
      }
      if (words[start] === '--') start++;
      // timeout's first operand is the duration; env's are more assignments.
      if (word === 'timeout' && start < words.length) start++;
    } else {
      break;
    }
  }
  return withFacts(words.slice(start), words.redirects ?? [], env);
}

// The redirects and assignments ride on the word list as non-enumerable properties, so a
// command still compares and prints as its plain list of words.
function withFacts(words, redirects, env) {
  Object.defineProperty(words, 'redirects', { value: redirects, enumerable: false });
  Object.defineProperty(words, 'env', { value: env, enumerable: false });
  return words;
}

// For a `git` command: its subcommand, that subcommand's arguments, and any `-c key=value`
// settings. Null for anything else.
export function gitInvocation(words) {
  if (!/(^|\/)git$/.test(words[0] ?? '')) return null;
  const configs = [];
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-c' || words[i] === '--config-env') configs.push(words[i + 1] ?? '');
    else if (words[i].startsWith('--config-env=')) configs.push(words[i].slice('--config-env='.length));
    i += ['-c', '-C', '--config-env', '--git-dir', '--work-tree', '--namespace'].includes(words[i]) ? 2 : 1;
  }
  return { sub: words[i] ?? '', args: words.slice(i + 1), configs };
}
