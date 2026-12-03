# PHP standards

Written once by hiro-harness. The project's to edit.

## Settings

- `declare(strict_types=1);` in every file.
- One formatter: Laravel Pint, or PHP-CS-Fixer with `@PER-CS`.
- PHPStan (Larastan for Laravel) at level 8 or higher. An older project starts with a generated baseline that only gets smaller.
- Commit `composer.lock` for an app. Run `composer audit` before a release.

## Code

- Types on every parameter, return and property. No `mixed` past the edge.
- Validate input at the edge (a Form Request in Laravel) and pass a typed object on.
- Enums for closed sets, `readonly` for values, `match` without a default you don't mean.
- Parameterised queries only. No user input in raw SQL, a shell command, `unserialize` or an include path.
- Authorise every action that reads or changes someone's data (a policy in Laravel).
- Mass assignment lists its fields. Eager-load what a loop reads.
- Catch the exception you can handle. Never an empty `catch`.

## Tests

- Pest or PHPUnit. Test files end in `Test.php`, or the gate does not count them.
- An HTTP feature: call the route, then assert status, body and what the database holds.
- Fakes at real boundaries only (mail, queue, HTTP). Each test makes its own data.
- A skip, a `todo` or an `only` needs `// harness-allow: <reason>` on the line above.
