#!/bin/sh
# Managed by hiro-harness: `hiro-harness init` rewrites this file. It runs the installed
# package's {{HOOK}} check (node_modules/hiro-harness/src/hooks/git-hook.mjs), and refuses
# loudly in a checkout where the package isn't installed, instead of letting git run nothing.
top="$(git rev-parse --show-toplevel)"
package=node_modules/hiro-harness/bin/hiro-harness.mjs
bin="$top/$package"
# An agent's worktree inside the main checkout (.claude/worktrees/) finds the main checkout's
# packages, the way Node does. A worktree anywhere else needs its own install.
if [ ! -f "$bin" ]; then
  main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
  case "$top/" in "$main"/*) bin="$main/$package" ;; esac
fi
if [ ! -f "$bin" ]; then
  echo "hiro-harness is not installed in this checkout, so the {{HOOK}} check can't run. Install the dependencies: {{INSTALL}}" >&2
  exit 1
fi
exec node "$bin" git-hook {{HOOK}} "$@"
