# React Native standards

Written once by hiro-harness. The project's to edit. `typescript.md` applies too.

- Screens hold no business logic: it lives in hooks and modules a plain test can reach.
- Long lists use `FlatList` or FlashList with stable keys.
- Styles come from the theme. Respect safe areas, the keyboard and font scaling.
- Every touchable has `accessibilityRole` and a label, and a 44 by 44 target.
- Secrets never ship in the bundle. Tokens go in secure storage, not AsyncStorage.
- Handle offline, slow, denied permission and returning from the background.
- Platform differences live in `.ios` and `.android` files or one `Platform.select`.

## Tests

- React Native Testing Library, found by role or text.
- A user flow: one Maestro flow (`.maestro/`) or Detox spec (`e2e/`), updated with the code, shown on both platforms.
