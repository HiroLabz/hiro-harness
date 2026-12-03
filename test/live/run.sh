#!/usr/bin/env bash
# Installs this checkout into a fresh sample project and checks that verify passes it, then
# fails on a broken test, a broken type and a skipped test. Works only in a new temporary folder.
set -euo pipefail
language="$1"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
app="$work/app"
export CI=1 GIT_CEILING_DIRECTORIES="$work"
w() { mkdir -p "$(dirname "$app/$1")"; cat > "$app/$1"; }

case "$language" in
  typescript)
    w package.json <<<'{"private":true,"type":"module","scripts":{"typecheck":"tsc --noEmit","lint":"tsc --noEmit","test":"npm run build && node --test a.test.mjs","build":"tsc --outDir dist"},"devDependencies":{"typescript":"5.9.3"}}'
    w tsconfig.json <<<'{"compilerOptions":{"strict":true,"module":"nodenext","target":"es2022","types":[]},"include":["src"]}'
    w src/a.ts <<<'export const add = (a: number, b: number): number => a + b;'
    w a.test.mjs <<<"import test from 'node:test';
import assert from 'node:assert';
import { add } from './dist/a.js';
test('add', () => assert.equal(add(1, 2), 3));"
    w .gitignore <<<$'node_modules/\ndist/'
    (cd "$app" && npm install --silent)
    breaks=("a.test.mjs|2), 3|2), 4" "src/a.ts|a + b|\"x\"" "a.test.mjs|test('add'|test.skip('add'") ;;
  react-native)
    w package.json <<<'{"private":true,"scripts":{"typecheck":"tsc --noEmit","lint":"tsc --noEmit","test":"jest"},"jest":{"preset":"jest-expo"}}'
    w tsconfig.json <<<'{"extends":"expo/tsconfig.base","compilerOptions":{"strict":true,"types":["jest"]}}'
    w App.tsx <<<"import { Text } from 'react-native';

export const label = (n: number): string => 'n' + n;
export default function App() {
  return <Text>{label(1)}</Text>;
}"
    w App.test.tsx <<<"import { label } from './App';

test('label', () => {
  expect(label(2)).toBe('n2');
});"
    w .gitignore <<<$'node_modules/\n.expo/\nexpo-env.d.ts'
    (cd "$app" && npm install --silent expo react react-native && npx expo install jest-expo jest @types/jest typescript @types/react -- --save-dev)
    breaks=("App.test.tsx|'n2'|'n3'" "App.tsx|'n' + n;|n;" "App.test.tsx|test('label'|test.skip('label'") ;;
  dart)
    dart create -t package "$app" >/dev/null
    breaks=("test/app_test.dart|isTrue|isFalse" "lib/app.dart|library;|library; int bad = 'x';" "test/app_test.dart|test('First Test', () {|test('First Test', skip: true, () {") ;;
  flutter)
    flutter create -t app --platforms web "$app" >/dev/null
    breaks=("test/widget_test.dart|findsOneWidget|findsNWidgets(7)" "lib/main.dart|void main() {|int bad = 'x'; void main() {" "test/widget_test.dart|smoke test', (|smoke test', skip: true, (") ;;
  php)
    w composer.json <<<'{"require":{"php":"^8.2"},"autoload":{"psr-4":{"App\\":"src/"}},"require-dev":{"laravel/pint":"^1","phpstan/phpstan":"^2","phpunit/phpunit":"^11"}}'
    w src/Sum.php <<<'<?php

namespace App;

class Sum
{
    public function add(int $a, int $b): int
    {
        return $a + $b;
    }
}'
    w tests/SumTest.php <<<'<?php

namespace Tests;

use App\Sum;
use PHPUnit\Framework\TestCase;

class SumTest extends TestCase
{
    public function test_add(): void
    {
        $this->assertSame(3, (new Sum)->add(1, 2));
    }
}'
    w phpunit.xml <<<'<phpunit bootstrap="vendor/autoload.php"><testsuites><testsuite name="t"><directory>tests</directory></testsuite></testsuites></phpunit>'
    w phpstan.neon <<<$'parameters:\n    level: 8\n    paths: [src]'
    w .gitignore <<<$'vendor/\n.phpunit*'
    (cd "$app" && composer install -q --no-interaction)
    breaks=('tests/SumTest.php|assertSame(3|assertSame(4' "src/Sum.php|return \$a + \$b;|return 'x';" "tests/SumTest.php|\$this->assertSame|\$this->markTestSkipped('x'); \$this->assertSame") ;;
  python)
    w requirements.txt <<<$'pytest\nruff\nmypy'
    w sums.py <<<$'def add(a: int, b: int) -> int:\n    return a + b'
    w test_sums.py <<<$'from sums import add\n\n\ndef test_add() -> None:\n    assert add(1, 2) == 3'
    w .gitignore <<<$'.venv/\n__pycache__/\n.*_cache/'
    python3 -m venv "$app/.venv"; export PATH="$app/.venv/bin:$PATH"
    (cd "$app" && python3 -m pip install -q -r requirements.txt)
    breaks=('test_sums.py|== 3|== 4' 'sums.py|return a + b|return "x"' 'test_sums.py|def test_add|@pytest.mark.skip\ndef test_add') ;;
  *) echo "unknown language: $language" >&2; exit 2 ;;
esac

cd "$app"
git init -q -b main
[ "$(git rev-parse --show-toplevel)" = "$(pwd -P)" ]
git config user.name Test
git config user.email test@example.com
node "$repo/bin/hiro-harness.mjs" install --yes --setup auto --pm npm </dev/null
git add -A
git commit -qm 'chore: add the project'
git branch development
git switch -qc feature/CU-86abc123-change

npm run -s verify
echo "== $language: verify passes"
for entry in "${breaks[@]}"; do
  IFS='|' read -r file from to <<<"$entry"
  cp "$file" "$work/original"
  FROM="$from" TO="$to" node -e "const fs=require('fs'),f=process.argv[1],t=fs.readFileSync(f,'utf8');const n=t.split(process.env.FROM).join(process.env.TO.replaceAll('\\\\n','\\n'));if(n===t){console.error('nothing to break in '+f);process.exit(1)}fs.writeFileSync(f,n)" "$file"
  if npm run -s verify >"$work/log" 2>&1; then echo "== $language: MISSED the break in $file: $to"; exit 1; fi
  cp "$work/original" "$file"
  echo "== $language: caught $file: $to"
done
