// How each language writes a test, a skip, a comment, and a comment that switches a check
// off. Read by the test ratchet, the comments and markers rules, the line limit and the
// suppressions figure. JavaScript/TypeScript covers React Native.
//   todo       unfinished work left in a comment; group 1 is the marker
//   off        a comment that switches a check off for added lines; group 1 names it
//   suppress   every one of those, for the ratchet's count (@ts-expect-error too)
//   hash       `#` starts a comment; block: `/* */` holds one
//   generated  files a tool writes, which no rule about code judges
const SLASH_TODO = /(?:\/\/|\/\*|^\s*\*).*?\b(TODO|FIXME|XXX|HACK)\b/;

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
    todo: /#.*?\b(TODO|FIXME|XXX|HACK)\b/,
    off: /#\s*(noqa\b|type:\s*ignore|pragma:\s*no\s*cover|pyright:\s*ignore|ty:\s*ignore|mypy:\s*ignore)/,
    hash: true,
    generated: /_pb2(?:_grpc)?\.pyi?$/,
  },
  {
    files: /\.dart$/,
    // package:test, flutter_test, bloc_test, patrol, golden_toolkit
    cases: count(/(?:^|[^\w.$])(?:test|testWidgets|testGoldens|blocTest|patrolTest|patrolWidgetTest)\s*(?:<[^(]*>)?\s*\(/g),
    skip: /\bskip:\s*(?!false\b|null\b)\S|^\s*@Skip\b|\bsolo:\s*true\b|\bmarkTestSkipped\s*\(/,
    todo: SLASH_TODO,
    off: /\/\/\s*(ignore(?:_for_file)?:|coverage:ignore)/,
    block: true,
    generated: /\.(?:g|freezed|mocks|gr|config|pb|pbenum|pbjson|pbserver)\.dart$/,
  },
  {
    files: /\.php$/,
    cases: phpCases,
    skip: /->markTest(?:Skipped|Incomplete)\s*\(|::markTest(?:Skipped|Incomplete)\s*\(|\)\s*->(?:skip\w*|todo|only)\s*\(|^\s*->(?:skip\w*|todo|only)\s*\(|^\s*todo\s*\(/,
    todo: /(?:\/\/|\/\*|^\s*\*|#(?!\[)).*?\b(TODO|FIXME|XXX|HACK)\b/,
    off: /(@phpstan-ignore|@psalm-suppress|phpcs:(?:ignore|disable)|@codeCoverageIgnore|@codingStandardsIgnore)/,
    hash: true,
    block: true,
  },
  {
    files: /\.[cm]?[jt]sx?$/,
    cases: count(/(?:^|[^\w.$])(?:it|test)(?:\.(?:each|concurrent|failing|only|skip)\b[^(`]*)?\s*[(`]/g),
    skip: /\b(?:describe|it|test)\.(?:skip|only|todo)\b|(?:^|[^\w.$])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
    todo: SLASH_TODO,
    off: /(istanbul ignore|c8 ignore|v8 ignore|@ts-ignore|eslint-disable|biome-ignore)/,
    suppress: /(?:\/\/|\/\*).*?(biome-ignore|eslint-disable|@ts-expect-error|@ts-ignore|@ts-nocheck|istanbul ignore|c8 ignore|v8 ignore)/,
    block: true,
    // A `.d.ts` is generated (next-env.d.ts) or describes code that lives elsewhere.
    generated: /\.d\.[cm]?ts$/,
  },
];

export const languageOf = (path) => LANGUAGES.find(({ files }) => files.test(path ?? '')) ?? null;
// A test file of another kind is read as JavaScript, as it always was.
export const testLanguage = (path) => languageOf(path) ?? LANGUAGES.at(-1);
