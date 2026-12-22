// `hiro-harness setup`: switches the git hooks on in this checkout. Projects set up before
// 0.4 call it from their `prepare` script; `init` replaces that with a plain
// `git config core.hooksPath .githooks || exit 0`, which needs no installed package.
// Quiet, and never fails an install.
import { hasHarness, loadConfig } from './lib/config.mjs';
import { repoRoot } from './lib/git.mjs';
import { ensureHooksPath, excludeAgentWorktrees } from './lib/hooks-path.mjs';

const root = repoRoot(process.cwd());
if (hasHarness(root)) {
  const config = loadConfig(root);
  excludeAgentWorktrees(root);
  const path = ensureHooksPath(root, config);
  if (path && path !== '.githooks' && config.hooks === 'githooks') {
    console.log(`hiro-harness: git hooks come from "${path}", so the harness's are not switched on. Run \`hiro-harness init --hooks integrate\`.`);
  }
}
process.exit(0);
