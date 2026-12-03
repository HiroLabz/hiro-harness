// How each language writes a test, a skip, and a comment that switches a check off. Read
// by the test ratchet and the comments rule. JavaScript/TypeScript covers React Native.
const TODO = '(?:TODO|FIXME|XXX|HACK)';

const count = (pattern) => (source) => (source.match(pattern) ?? []).length;

// PHPUnit: `function testX(`, or any function under #[Test] or @test. Pest: it(…), test(….
function phpCases(source) {
  let cases = (source.match(/^[ \t]*(?:it|test)\s*\(/gm) ?? []).length;
  let marked = false;
  for (const line of source.split('\n')) {
    if (/#\[\s*(?:\\?[\w\\]*\\)?Test\b|^\s*\/?\*+\s*@test\b/.test(line)) marked = true;
    const name = /^\s*(?:(?:public|protected|private|final|static|abstract)\s+)*function\s+(\w+)\s*\(/.exec(line)?.[1];
    if (!name) continue;
    if (marked || /^test/.test(name)) cases++;
    marked = false;
  }
  return cases;
}

const LANGUAGES = [
  {
    files: /\.pyi?$/,
    cases: count(/^[ \t]*(?:async[ \t]+)?def[ \t]+test\w*[ \t]*\(/gm),
    skip: /@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(|@unittest\.(?:skip|skipIf|skipUnless|expectedFailure)\b/,
    marker: new RegExp(`#.*?\\b(${TODO})\\b|#\\s*(noqa\\b|type:\\s*ignore|pragma:\\s*no\\s*cover|pyright:\\s*ignore|ty:\\s*ignore|mypy:\\s*ignore)`),
  },
  {
    files: /\.dart$/,
    // package:test, flutter_test, bloc_test, patrol, golden_toolkit
    cases: count(/(?:^|[^\w.$])(?:test|testWidgets|testGoldens|blocTest|patrolTest|patrolWidgetTest)\s*(?:<[^(]*>)?\s*\(/g),
    skip: /\bskip:\s*(?!false\b|null\b)\S|^\s*@Skip\b|\bsolo:\s*true\b|\bmarkTestSkipped\s*\(/,
    marker: new RegExp(`(?:\\/\\/|\\/\\*|^\\s*\\*).*?\\b(${TODO})\\b|\\/\\/\\s*(ignore(?:_for_file)?:|coverage:ignore)`),
  },
  {
    files: /\.php$/,
    cases: phpCases,
    skip: /->markTest(?:Skipped|Incomplete)\s*\(|::markTest(?:Skipped|Incomplete)\s*\(|\)\s*->(?:skip\w*|todo|only)\s*\(|^\s*->(?:skip\w*|todo|only)\s*\(|^\s*todo\s*\(/,
    marker: new RegExp(`(?:\\/\\/|\\/\\*|^\\s*\\*|#(?!\\[)).*?\\b(${TODO})\\b|(@phpstan-ignore|@psalm-suppress|phpcs:(?:ignore|disable)|@codeCoverageIgnore|@codingStandardsIgnore)`),
  },
  {
    files: /\.[cm]?[jt]sx?$/,
    cases: count(/(?:^|[^\w.$])(?:it|test)(?:\.(?:each|concurrent|failing|only|skip)\b[^(`]*)?\s*[(`]/g),
    skip: /\b(?:describe|it|test)\.(?:skip|only|todo)\b|(?:^|[^\w.$])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
    marker: new RegExp(`(?:\\/\\/|\\/\\*|^\\s*\\*).*?\\b(${TODO})\\b|(istanbul ignore|c8 ignore|v8 ignore|@ts-ignore|eslint-disable|biome-ignore)`),
  },
];

export const languageOf = (path) => LANGUAGES.find(({ files }) => files.test(path ?? '')) ?? null;
// A test file of another kind is read as JavaScript, as it always was.
export const testLanguage = (path) => languageOf(path) ?? LANGUAGES.at(-1);
