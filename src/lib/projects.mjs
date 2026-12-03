// The Dart, Flutter, PHP and Python projects in a repository, and the verify steps each can
// run. From files only: the root, its folders, and one level below (apps/mobile).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const IGNORED = new Set(['node_modules', 'vendor', 'build', 'dist', 'ios', 'android', 'example', 'examples']);

export function projectDirs(root, depth = 2) {
  const dirs = ['.'];
  const walk = (dir, left) => {
    let entries = [];
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED.has(entry.name)) continue;
      const path = dir === '.' ? entry.name : `${dir}/${entry.name}`;
      dirs.push(path);
      if (left > 1) walk(path, left - 1);
    }
  };
  walk('.', depth);
  return dirs;
}

const text = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};
const json = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const at = (dir) => (dir === '.' ? '' : `${dir}/`);
const within = (dir, command) => (dir === '.' ? command : `cd ${dir} && ${command}`);

export function dartProjects(root) {
  return projectDirs(root).filter((dir) => existsSync(join(root, dir, 'pubspec.yaml'))).map((dir) => {
    const pubspec = text(join(root, dir, 'pubspec.yaml'));
    return {
      dir,
      flutter: /^\s*sdk:\s*flutter\s*$/m.test(pubspec),
      tests: existsSync(join(root, dir, 'test')) || /^\s+(?:test|flutter_test):/m.test(pubspec),
      integration: /^\s+(?:integration_test|patrol):/m.test(pubspec) || existsSync(join(root, dir, 'integration_test')),
      strict: /strict-casts:\s*true/.test(text(join(root, dir, 'analysis_options.yaml'))),
    };
  });
}

export function dartSteps({ dir, flutter, tests }) {
  const label = dir === '.' ? (flutter ? 'flutter' : 'dart') : dir.replaceAll('/', '-');
  const tool = flutter ? 'flutter' : 'dart';
  const paths = [`${at(dir)}**`];
  const dart = [`${at(dir)}**/*.dart`];
  return [
    // The root may hold other projects and node_modules, so the folders are named.
    { name: `${label}:format`, run: within(dir, 'dart format --output=none --set-exit-if-changed .'), changed: 'dart format --output=none --set-exit-if-changed {files}', staged: 'dart format --output=none --set-exit-if-changed {files}', paths: dart },
    { name: `${label}:analyze`, run: within(dir, flutter ? 'flutter analyze' : 'dart analyze --fatal-infos'), paths },
    ...(tests ? [{ name: `${label}:test`, run: within(dir, `${tool} test`), paths }] : []),
  ];
}

export function phpProjects(root) {
  return projectDirs(root).filter((dir) => existsSync(join(root, dir, 'composer.json'))).map((dir) => {
    const composer = json(join(root, dir, 'composer.json')) ?? {};
    const deps = { ...composer.require, ...composer['require-dev'] };
    return {
      dir,
      deps,
      php: composer.require?.php ?? null,
      laravel: Boolean(deps['laravel/framework']),
      pint: Boolean(deps['laravel/pint']),
      csFixer: Boolean(deps['friendsofphp/php-cs-fixer']),
      phpcs: Boolean(deps['squizlabs/php_codesniffer']),
      phpstan: Boolean(deps['phpstan/phpstan'] || deps['larastan/larastan'] || deps['nunomaduro/larastan']),
      psalm: Boolean(deps['vimeo/psalm']),
      pest: Boolean(deps['pestphp/pest']),
      phpunit: Boolean(deps['phpunit/phpunit']),
    };
  });
}

export function phpSteps(project) {
  const { dir } = project;
  const label = dir === '.' ? 'php' : dir.replaceAll('/', '-');
  const paths = [`${at(dir)}**`];
  const bin = (command) => within(dir, `php vendor/bin/${command}`);
  const steps = [];
  if (project.pint) steps.push({ name: `${label}:format`, run: bin('pint --test'), paths });
  else if (project.csFixer) steps.push({ name: `${label}:format`, run: bin('php-cs-fixer fix --dry-run --diff'), paths });
  else if (project.phpcs) steps.push({ name: `${label}:format`, run: bin('phpcs'), paths });
  if (project.phpstan) steps.push({ name: `${label}:analyze`, run: bin('phpstan analyse --no-progress --memory-limit=1G'), paths });
  else if (project.psalm) steps.push({ name: `${label}:analyze`, run: bin('psalm --no-progress'), paths });
  if (project.pest) steps.push({ name: `${label}:test`, run: bin('pest'), paths });
  else if (project.phpunit) steps.push({ name: `${label}:test`, run: bin('phpunit'), paths });
  return steps;
}

// The languages besides JavaScript, for CI and the docs.
export const ciSetup = {
  dart(projects) {
    const flutter = projects.some((project) => project.flutter);
    const action = flutter ? '      - uses: subosito/flutter-action@v2\n        with:\n          channel: stable\n          cache: true' : '      - uses: dart-lang/setup-dart@v1';
    return [action, ...projects.map((project) => `      - run: ${within(project.dir, `${project.flutter ? 'flutter' : 'dart'} pub get`)}`)].join('\n');
  },
  php(projects) {
    // The newest version the constraint names: ^8.2 is 8.2, ^8.2|^8.3 is 8.3.
    const versions = projects.flatMap(({ php }) => String(php ?? '').match(/\d+\.\d+/g) ?? []).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return [`      - uses: shivammathur/setup-php@v2\n        with:\n          php-version: '${versions.at(-1) ?? '8.4'}'\n          coverage: none`, ...projects.map((project) => `      - run: ${within(project.dir, 'composer install --no-interaction --prefer-dist')}`)].join('\n');
  },
  pip(projects) {
    return ["      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.x'", ...projects.map((project) => `      - run: ${within(project.dir, project.install)}`)].join('\n');
  },
};
