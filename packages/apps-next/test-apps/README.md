# Test apps

The test apps, each in its own directory (`test-apps/<name>/`), written
as an author would from the authoring skill. This is the one place an app
typechecks and runs its own tests against the pinned Effect and the
platform's source:

- `bun run check` typechecks the whole directory with `tsconfig.json` here
  (`apps` resolves to `../src`).
- `bun run apps-next:test` runs every `test-apps/**/*.test.ts`.
- Scenarios deploy an app from here with `readAppDirectory`.

Nothing here is published (`../.npmignore`).
