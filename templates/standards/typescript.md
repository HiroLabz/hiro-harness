# TypeScript standards

The project owns this file: `hiro-harness init` created it once and never overwrites it. Edit it when the team agrees a rule.

These are the rules for TypeScript in this project. Types and lint check most of them. The
rest are for you and the reviewer.

## Compiler

`tsconfig.json` turns these on, and they stay on:

| Option | What it buys |
|---|---|
| `strict` | No implicit `any`, null checks, strict function types |
| `noUncheckedIndexedAccess` | `items[0]` is `T \| undefined` until you check it |
| `exactOptionalPropertyTypes` | `{ name?: string }` does not accept `name: undefined` |
| `noImplicitOverride` | A method that overrides says `override` |
| `noFallthroughCasesInSwitch` | Every `case` ends or says why it falls through |
| `verbatimModuleSyntax` | Type-only imports are written `import type`, so nothing is imported by accident |

Never loosen an option to make an error go away. The error is the point. If you believe an
option is wrong for this project, stop and say why: changing it is a person's decision.

## Lint

ESLint runs typescript-eslint `strictTypeChecked` and `stylisticTypeChecked`, with type
information (`parserOptions.projectService`).

- Never disable a rule inline. No `eslint-disable`, no `@ts-ignore`: the harness refuses
  `@ts-ignore` on any line you add.
- `@ts-expect-error` only with a reason on the same line, and only when a person has
  decided the code stays as it is. It is for a known gap in a library's types, never for
  your own code.
- A rule that fires is telling you something. Fix the code.

## Types

**No `any`.** Take `unknown` and narrow it.

```ts
// Bad
function label(value: any) { return value.name; }

// Good
function label(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'name' in value && typeof value.name === 'string') {
    return value.name;
  }
  throw new TypeError('expected an object with a name');
}
```

**No non-null `!`**, except right after a check the compiler can't follow. Prefer a check it
can: `if (!user) throw ...`, `?.`, `??`.

**Parse external data at the boundary.** A response, a form, `localStorage`, a query string
or an env var is `unknown` until a schema says otherwise. Use zod (or what the project
already uses). Never cast with `as`.

```ts
// Bad
const settings = JSON.parse(raw) as Settings;

// Good
const settings = SettingsSchema.parse(JSON.parse(raw));
```

**Discriminated unions over boolean flags.** A state that can't exist should be impossible
to write.

```ts
// Bad
type Load = { loading: boolean; error?: string; data?: Item[] };

// Good
type Load =
  | { status: 'loading' }
  | { status: 'failed'; error: string }
  | { status: 'loaded'; items: Item[] };
```

**Exhaustive `switch`.** End it with a `never` check, so a new member breaks the build.

```ts
switch (load.status) {
  case 'loading': return <Spinner />;
  case 'failed': return <LoadError message={load.error} />;
  case 'loaded': return <ItemList items={load.items} />;
  default: {
    const unhandled: never = load;
    throw new Error(`unhandled status: ${JSON.stringify(unhandled)}`);
  }
}
```

**One source for each type.** Derive types from where the data is defined: the generated
API client, a zod schema (`z.infer`), a `const` array (`(typeof ROLES)[number]`). Never copy
a type by hand.

## Errors

- Throw `Error` subclasses, or return a typed result (`{ ok: true; value } | { ok: false; error }`).
  Never throw a string or a plain object.
- Never swallow an error. A `catch` handles it, adds context and rethrows, or turns it into
  a typed result. An empty `catch` or one that only logs is a bug.
- An error a user can hit has a designed state: a message, a way to retry or go back.
  `console.error` is not an error state.

```ts
// Bad
try { await save(item); } catch (e) { console.error(e); }

// Good
const result = await save(item);
if (!result.ok) return { status: 'failed', error: 'Could not save. Try again.' };
```

## Modules and boundaries

- Named exports only. Default exports only where the framework requires them: Next.js
  `page.tsx`, `layout.tsx`, `error.tsx`, `not-found.tsx` and the like. Route handlers export
  named `GET`, `POST`.
- Import a package or a feature folder through its public entry (`@/features/billing`),
  never a file inside it.
- Code that reads secrets, the database or the file system starts with
  `import 'server-only';`. A client component never imports it, directly or through another
  module.

## Next.js App Router

- Components are Server Components by default. Add `"use client"` only to the leaf that
  needs state, effects or browser APIs, never to a page or a layout to make an error go away.
- Fetch data on the server, in the Server Component or a server-only module. Not in
  `useEffect`.
- A Server Action is a public endpoint. It parses its input with a schema and checks who is
  calling before it does anything.
- Nothing secret goes in a `NEXT_PUBLIC_*` variable: everything in one is shipped to the
  browser.

## Calling the API

- Use the client generated from the FastAPI OpenAPI schema. Never write a request or
  response type by hand, and never call `fetch` on an API path the client covers.
- When the API schema changes, regenerate the client in the same branch. A verify step fails
  when the committed client and the schema drift apart.
- Import the generated types; don't redeclare them.

```ts
// Bad
type Item = { id: number; title: string };
const res = await fetch(`${API_URL}/items/${id}`);

// Good
const { data, error } = await api.GET('/items/{item_id}', { params: { path: { item_id: id } } });
```

## Tests

- Vitest for units. Test behaviour through the public interface: call the function or the
  module's entry, assert what comes out.
- Expected values are literals, never computed by the code under test.
- Don't mock what you own. Mock only what production isolates too: a third party, the clock.
- What a user sees is proven by a Playwright test that drives the running app, not by a
  unit test of a component. The `e2e-tests` skill (`.claude/skills/e2e-tests/SKILL.md`) has
  the rules.

## Naming and functions

- Names are short and specific: `unpaidInvoices`, not `data` or `invoiceListArray`.
  Booleans read as a question: `isOpen`, `hasAccess`.
- A function does one thing. If its name needs "and", split it.
- Prefer early returns to nested `if`.
- No comment that restates the code. A comment says why, when the code can't.
