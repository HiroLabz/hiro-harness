// The branch and commit message rules, in one place. The git hooks, the Claude Code
// guards, pr.mjs and CI's check-pr.mjs all call these, so a name or a message is judged
// the same way everywhere.

const EXAMPLE_ISSUE = 'CU-86abc123';

// `bugfix/` is accepted wherever `fix/` is: ticket runners and Git Flow tools cut that name.
// With issueRequired false the id may be left out; one that is there still counts.
export function branchRegex(config) {
  const types = [...config.branches.types, ...(config.branches.types.includes('fix') ? ['bugfix'] : [])].join('|');
  const issue = `(${config.issuePattern})-`;
  return new RegExp(`^(?:${types})/${config.issueRequired === false ? `(?:${issue})?` : issue}[a-z0-9]+(?:-[a-z0-9]+)*$`);
}

// The branch Claude Code makes for a worktree of its own (`worktree-agent-a1b2`, or
// `worktree-<name>`). It holds an agent's work until that is merged into the task's branch:
// commits are fine there, a push or a pull request is not.
export const isAgentBranch = (name) => /^worktree-[A-Za-z0-9._+-]+$/.test(name);

export function isProtected(name, config) {
  return config.branches.protected.includes(name);
}

// Null when the name is fine, else the reason, with an example.
export function branchProblem(name, config) {
  if (branchRegex(config).test(name)) return null;
  const types = config.branches.types.map((type) => `${type}/`).join(' or ');
  if (config.issueRequired === false) {
    return (
      `Branch "${name}" does not follow the pattern <type>/<short-slug>: ${types}, the task id if there is one, ` +
      `then lowercase words joined by hyphens. Example: ${config.branches.types[0]}/add-login-form.`
    );
  }
  return (
    `Branch "${name}" does not follow the pattern <type>/<ISSUE-ID>-<short-slug>: ` +
    `${types}, the ClickUp task id, then lowercase words joined by hyphens. ` +
    `Example: ${config.branches.types[0]}/${EXAMPLE_ISSUE}-add-login-form.`
  );
}

export function issueIdFromBranch(name, config) {
  const match = branchRegex(config).exec(name);
  return match?.[1] ?? null;
}

export function findIssueId(text, config) {
  const match = new RegExp(`(?:^|[^A-Za-z0-9])(${config.issuePattern})(?![A-Za-z0-9])`).exec(text);
  return match ? match[1] : null;
}

// Messages git writes itself, or that a later rebase rewrites.
const EXEMPT_HEADER = /^(Merge |Revert "|fixup! |squash! |amend! )/;

export function isExemptHeader(header) {
  return EXEMPT_HEADER.test(header);
}

// Problems with the first line of a commit message, or a PR title (which becomes the
// squash commit's first line).
export function headerProblems(header, config) {
  const { types, maxHeaderLength } = config.commit;
  const match = new RegExp(`^(${types.join('|')})(\\([a-z0-9][a-z0-9._/-]*\\))?(!)?: (.+)$`).exec(header);
  if (!match) {
    return [
      `"${header}" is not in the form <type>(<optional scope>): <summary>. ` +
        `Types: ${types.join(', ')}. Example: feat(auth): add password reset form.`,
    ];
  }
  const problems = [];
  const summary = match[4];
  if (header.length > maxHeaderLength) {
    problems.push(`The first line is ${header.length} characters; the limit is ${maxHeaderLength}.`);
  }
  if (summary.endsWith('.')) problems.push('The summary must not end with a full stop.');
  // A name from the code (`FormatCallType`, GitHub) keeps its capitals; a sentence does not.
  if (/^[A-Z][a-z]+(?![A-Za-z0-9_]*[A-Z_0-9(.])/.test(summary)) {
    problems.push('The summary starts in lower case and reads as an instruction: "add", not "Add" or "Added".');
  }
  return problems;
}

// The message as git will record it: comment lines and everything under the scissors line
// removed.
export function cleanMessage(raw) {
  const lines = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith('# ------------------------ >8')) break;
    if (!line.startsWith('#')) lines.push(line);
  }
  return lines.join('\n').trim();
}

export function commitProblems(raw, config) {
  const message = cleanMessage(raw);
  if (message === '') return ['The commit message is empty.'];
  const lines = message.split('\n');
  if (isExemptHeader(lines[0])) return [];
  const problems = headerProblems(lines[0], config);
  if (lines.length > 1 && lines[1].trim() !== '') {
    problems.push('Leave the second line blank: the body starts on the third line.');
  }
  return problems;
}
