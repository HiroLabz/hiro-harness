# Dart and Flutter standards

Written once by hiro-harness. The project's to edit.

## Settings

`analysis_options.yaml`:

```yaml
include: package:flutter_lints/flutter.yaml # package:lints/recommended.yaml without Flutter
analyzer:
  language:
    strict-casts: true
    strict-inference: true
    strict-raw-types: true
linter:
  rules:
    - unawaited_futures
    - avoid_dynamic_calls
    - use_build_context_synchronously
```

`dart format` decides layout. Commit `pubspec.lock` for an app.

## Code

- No `dynamic` and no `!` on a value that can be null: check it, or make the type say so.
- Parse external data once, at the edge, into a typed object. No `Map<String, dynamic>` past it.
- Model a closed set with a sealed class or enum and an exhaustive `switch`.
- Await every future, or mark it `unawaited` on purpose. Check `mounted` after an await before using a `BuildContext`.
- Dispose controllers, subscriptions and focus nodes.
- Widgets hold no business logic: it lives in a class a plain test can reach.
- Give every tappable thing a semantic label and a 48 by 48 target.

## Tests

- Logic: `test`. A widget: `testWidgets`, found by text or semantics, not by type.
- A user flow: `integration_test/` or Patrol, one file per flow, updated with the code.
- Pump until the thing you expect appears. No sleeps.
- `skip:` needs `// harness-allow: <reason>` on the line above.
