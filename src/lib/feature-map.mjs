// The verify-app feature map (.claude/skills/verify-app/features/), checked the way a test
// file is: a recipe is only worth following if it is findable, complete and points at
// things that exist.
//
//   featureMap(root, config)    the index, the recipes, and every problem with its fix
//   recipesTouching(map, files) the recipes that name a file this change touched
//   recipeProblems(map, ...)    with featureMap.require on: the recipes a branch left behind
//
// A recipe is "<feature>.md" beside README.md. The README's "## Features" section lists each
// one as "- [Feature](<feature>.md): ...". A recipe has the outline's three sections a run
// can't do without, and every test file or source path it names in backticks exists.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { matchesAny } from './glob.mjs';

export const FEATURES_DIR = '.claude/skills/verify-app/features';
const REQUIRED = ['How to get to it', 'Driving it', 'What proves it worked'];
// Paths a recipe names in backticks: anything with a slash and a file extension, with an
// optional :line. Routes (/sign-in) and globs are not files, so they are left alone. One that
// starts with ./ or ../ is relative to the recipe's folder; the rest to the project root.
const PATH = /`((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.[\]()-]+)+\.[a-z]{1,5})(?::\d+(?:-\d+)?)?`/g;

function headings(text) {
  return text
    .split('\n')
    .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1])
    .filter(Boolean)
    .map((heading) => heading.replace(/\s*\(.*\)\s*$/, '').toLowerCase());
}

function indexSection(readme) {
  const lines = readme.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const start = lines.findIndex((line) => /^##\s+Features\s*$/i.test(line));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

export function featureMap(root, config = {}) {
  const dir = config.featureMap?.dir ?? FEATURES_DIR;
  const abs = join(root, dir);
  if (!existsSync(abs)) return { dir, present: false, recipes: [], drafts: [], problems: [] };
  const problems = [];
  const files = readdirSync(abs).filter((file) => file.endsWith('.md') && file !== 'README.md').sort();
  const readmePath = join(abs, 'README.md');
  const readme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : null;
  const index = readme === null ? null : indexSection(readme);
  if (readme === null) {
    if (files.length > 0) problems.push(`${dir}/README.md is missing: it is the index the verify-app skill starts from. Run \`hiro-harness init\` to create it, then list each recipe under "## Features".`);
  } else if (index === null) {
    if (files.length > 0) problems.push(`${dir}/README.md has no "## Features" section. Add one, with a line per recipe: - [Feature](<feature>.md): what it covers.`);
  }

  const linked = [...(index ?? '').matchAll(/\]\(([^)\s]+\.md)\)/g)].map((match) => match[1].replace(/^\.\//, ''));
  const seen = new Set();
  for (const link of linked) {
    if (seen.has(link)) problems.push(`${dir}/README.md lists ${link} twice. Keep one line per recipe.`);
    seen.add(link);
    if (!files.includes(link)) problems.push(`${dir}/README.md links ${link}, which does not exist. Write the recipe, or remove the line.`);
  }
  if (index !== null) {
    for (const file of files) {
      if (!seen.has(file)) problems.push(`${dir}/${file} is not in the index. Add "- [<Feature>](${file}): <what it covers>" under "## Features" in README.md.`);
    }
  }

  const recipes = [];
  const drafts = [];
  for (const file of files) {
    const text = readFileSync(join(abs, file), 'utf8');
    const have = headings(text);
    const missing = REQUIRED.filter((heading) => !have.includes(heading.toLowerCase()));
    if (missing.length > 0) {
      problems.push(`${dir}/${file} has no ${missing.map((heading) => `"## ${heading}"`).join(', ')} section. A recipe says how to reach the feature, how to drive it and what end state proves it worked (README.md has the outline).`);
    }
    const firstLine = text.split('\n').find((line) => line.trim() && !line.startsWith('#')) ?? '';
    // "Draft: not driven yet", in bold or not: the marker starts the line.
    if (/^\W*draft\b/i.test(firstLine)) drafts.push(file);
    // `./x` and `../x` are relative to the recipe, like a Markdown link; the rest to the root.
    const named = [...new Set([...text.matchAll(PATH)].map((match) => match[1]))];
    const where = (path) => (/^\.{1,2}\//.test(path) ? join(abs, path) : join(root, path));
    const absent = named.filter((path) => !existsSync(where(path)));
    const paths = named.map((path) => (/^\.{1,2}\//.test(path) ? relative(root, where(path)) : path));
    if (absent.length > 0) {
      problems.push(`${dir}/${file} names ${absent.map((path) => `\`${path}\``).join(', ')}, which ${absent.length === 1 ? 'does' : 'do'} not exist. The recipe has drifted: find where it moved and fix the recipe (the engineering skill, methods/maintain-verification-skill.md), or remove the reference.`);
    }
    recipes.push({ file, paths });
  }
  return { dir, present: true, recipes, drafts, problems };
}

// The recipes that name a file in `files`: a change to that file may have made the recipe
// wrong, so the agent drives it again or reads it against the change.
export function recipesTouching(map, files) {
  // The skill's own files (app.md, the recipes) changing is upkeep, not a change to the feature.
  const skillDir = map.dir.replace(/\/features$/, '/');
  const changed = new Set(files.filter((file) => !file.startsWith(skillDir)));
  return map.recipes
    .map((recipe) => ({ file: recipe.file, touched: recipe.paths.filter((path) => changed.has(path)) }))
    .filter((recipe) => recipe.touched.length > 0);
}

// featureMap.require: a branch with a feat or fix commit (`userVisible`) that changes a file a
// recipe names updates the recipe; a refactor, test or chore branch need not. On every
// branch, a new screen (a file matching `screens`) is named by a recipe. `changed` is every
// path the branch changed, deletions included: deleting a file a recipe names changes the
// feature, and the recipe must stop naming it anyway. A changed file matching `ignore` (unit
// tests) never asks for a recipe edit. `added` is only the paths the branch added or renamed
// to. Each problem names its fix.
export function recipeProblems(map, { changed, added, screens = [], ignore = [], userVisible = false }) {
  const problems = [];
  const edited = new Set(changed);
  const relevant = changed.filter((file) => !matchesAny(file, ignore));
  const stale = userVisible ? recipesTouching(map, relevant).filter((recipe) => !edited.has(`${map.dir}/${recipe.file}`)) : [];
  for (const recipe of stale) {
    problems.push(`${map.dir}/${recipe.file} names ${recipe.touched.map((path) => `\`${path}\``).join(', ')}, which this branch changed, but the recipe is unchanged, and this branch has feat or fix commits. Drive it again in the running app (the verify-app skill), then update its "## Driving it" steps or "## What proves it worked" to what you saw.`);
  }
  const named = new Set(map.recipes.flatMap((recipe) => recipe.paths));
  const unnamed = added.filter((file) => matchesAny(file, screens) && !named.has(file));
  for (const file of unnamed) {
    problems.push(`\`${file}\` is a new screen (featureMap.screens) that no recipe names. Add a recipe for it in ${map.dir} and list it in README.md under "## Features", or extend the recipe of the feature it belongs to: name the file in backticks under "## How to get to it", with the steps to drive it.`);
  }
  return problems;
}
