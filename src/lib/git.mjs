// Git helpers shared by verify, the hooks and the PR check.
//
// The tree fingerprint is the id of a git tree object built from the working tree:
// everything git would commit, tracked or not, minus what .gitignore excludes. It is built
// in a scratch index, so the real index and the stash are never touched. Two trees with the
// same fingerprint have the same files, which is how "has this exact tree passed verify?"
// is answered.
//
// State lives in the git dir (per worktree, never committed):
//   <git-dir>/harness/last-pass           fingerprint of the last tree a FULL verify passed
//   <git-dir>/harness/last-fast-pass      the same for a --fast run; never counts for a PR
//   <git-dir>/harness/last-pass-summary   that full run's summary lines and HEAD
//   <git-dir>/harness/last-failure        the failure block of the last step that failed
//   <git-dir>/harness/verify.lock/pid     the verify running in this worktree, if any
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function git(root, args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() };
}

export function repoRoot(cwd) {
  const result = git(cwd, ['rev-parse', '--show-toplevel']);
  return result.ok && result.out ? result.out : null;
}

export function stateDir(root) {
  const result = git(root, ['rev-parse', '--absolute-git-dir']);
  if (!result.ok) return null;
  const dir = join(result.out, 'harness');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function currentBranch(root) {
  const result = git(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return result.ok ? result.out : '';
}

export function hasCommits(root) {
  return git(root, ['rev-parse', '--verify', '-q', 'HEAD']).ok;
}

export function headSha(root) {
  const result = git(root, ['rev-parse', 'HEAD']);
  return result.ok ? result.out : '';
}

// Null when it can't be taken. Callers treat null as "changed", so a broken fingerprint
// runs the gate; it never skips it.
export function fingerprint(root) {
  const dir = stateDir(root);
  if (!dir) return null;
  // One scratch index per worktree, kept between runs so git's stat cache makes the next
  // `add -A` cheap.
  const index = join(dir, 'fingerprint-index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  if (!git(root, ['add', '-A', '.'], { env }).ok) {
    // A run that was killed leaves its lock or a half-written index behind, which would
    // fail every later fingerprint. Start the scratch index again, once.
    rmSync(`${index}.lock`, { force: true });
    rmSync(index, { force: true });
    if (!git(root, ['add', '-A', '.'], { env }).ok) return null;
  }
  const tree = git(root, ['write-tree'], { env });
  return tree.ok && tree.out ? tree.out : null;
}

// One verify per worktree at a time: two runs would write the same coverage report and
// judge each other's. { ok: true } once taken (released when this process exits), or
// { ok: false, holder: <pid> } while a live process holds it. A lock whose holder died is
// taken over.
export function takeVerifyLock(root) {
  const dir = stateDir(root);
  if (!dir) return { ok: true };
  const lock = join(dir, 'verify.lock');
  const take = () => {
    try {
      mkdirSync(lock);
    } catch {
      return false;
    }
    writeFileSync(join(lock, 'pid'), String(process.pid));
    process.on('exit', () => rmSync(lock, { recursive: true, force: true }));
    return true;
  };
  if (take()) return { ok: true };
  let holder = 0;
  try {
    holder = Number(readFileSync(join(lock, 'pid'), 'utf8').trim());
  } catch {
    // No pid yet: the holder took the folder a moment ago and is writing it.
    return { ok: false, holder: 0, lock };
  }
  // An empty or garbled pid is a holder that died mid-write: process.kill(0) would signal
  // this process group and always succeed.
  if (Number.isInteger(holder) && holder > 0) {
    try {
      process.kill(holder, 0);
      return { ok: false, holder, lock };
    } catch (error) {
      // EPERM: alive, but another user's process.
      if (error.code === 'EPERM') return { ok: false, holder, lock };
    }
  }
  rmSync(lock, { recursive: true, force: true });
  return take() ? { ok: true } : { ok: false, holder, lock };
}

// The files that differ between two fingerprints.
export function changedBetween(root, from, to) {
  const result = git(root, ['diff-tree', '-r', '--name-only', from, to]);
  return result.ok && result.out ? result.out.split('\n') : [];
}

function readState(root, name) {
  const dir = stateDir(root);
  if (!dir || !existsSync(join(dir, name))) return '';
  return readFileSync(join(dir, name), 'utf8').trim();
}

function writeState(root, name, value) {
  const dir = stateDir(root);
  if (dir) writeFileSync(join(dir, name), `${value}\n`);
}

// A pass is recorded per mode. `full` keeps the pre-0.4 file names, so an upgrade keeps
// its record. A --fast pass never counts for a PR; a changed pass does.
const PASS_FILE = { full: 'last-pass', changed: 'last-changed-pass', fast: 'last-fast-pass' };

export const lastPass = (root, mode = 'full') => readState(root, PASS_FILE[mode]);
export const lastFastPass = (root) => lastPass(root, 'fast');

// `base` is the merge base the run compared with: a later run against another base judges
// different changes, so `verify --reuse` only reuses a pass with the same one.
export function recordPass(root, stamp, lines, mode = 'full', base = null) {
  writeState(root, PASS_FILE[mode], stamp);
  if (mode !== 'fast') {
    writeState(root, `${PASS_FILE[mode]}-summary`, JSON.stringify({ fingerprint: stamp, head: headSha(root), mode, base, at: new Date().toISOString(), lines }));
  }
}

// Git's own variables (GIT_DIR, GIT_INDEX_FILE, …) as a git hook sees them. A verify run
// from a hook without them judges the checkout, and a test that makes its own repository
// doesn't act on this one.
export function withoutGitHookEnv(root) {
  const env = { ...process.env };
  for (const name of git(root, ['rev-parse', '--local-env-vars']).out.split('\n')) delete env[name];
  return env;
}
export const recordFastPass = (root, stamp) => recordPass(root, stamp, [], 'fast');

// Does a pass recorded on one tree still hold for another? Yes when they are the same tree,
// or when only docs changed in between (verify.docsOnly).
export function passCovers(root, recorded, current, docsOnly, matches) {
  if (!recorded || !current) return false;
  if (recorded === current) return true;
  const changed = changedBetween(root, recorded, current);
  return changed.length > 0 && changed.every((file) => matches(file, docsOnly));
}

// The pass that covers this tree, full first: { mode, summary } or null.
export function coveringPass(root, stamp, docsOnly, matches, modes = ['full', 'changed']) {
  for (const mode of modes) {
    const recorded = lastPass(root, mode);
    if (!passCovers(root, recorded, stamp, docsOnly, matches)) continue;
    let summary = null;
    try {
      summary = JSON.parse(readState(root, `${PASS_FILE[mode]}-summary`));
    } catch {
      // A pass without its summary still counts for the Stop hook.
    }
    if (summary && summary.fingerprint !== recorded) summary = null;
    return { mode, summary };
  }
  return null;
}

// Are these the same folder? On Windows a shell can start in `c:\repo` while git answers
// `C:/repo`, and the JavaScript realpathSync keeps the case it is given. The native one
// returns the name on disk; the comparison also ignores case where the file system does.
export function sameFolder(a, b, { real = realpathSync.native, platform = process.platform } = {}) {
  const canonical = (path) => {
    const found = real(path).replaceAll('\\', '/').replace(/(?<=.)\/+$/, '');
    return platform === 'win32' ? found.toLowerCase() : found;
  };
  return canonical(a) === canonical(b);
}
