# Codemode says that loading it changes nothing

`@opencode-ai%2Fcodemode@0.0.0-dev-19272.patch` also adds `"sideEffects": false` to the package's
`package.json`.

The API Workers use only its result schemas. Its interpreter imports `acorn`, and neither package said
whether loading it had an effect, so the bundler dropped the interpreter and kept `acorn`: about
114,000 bytes that every cold start compiled and nothing called. No file in the package does more
than define its own values when it loads, so a bundler may leave out the ones a Worker does not use.
A Worker that runs programs uses the interpreter, and keeps `acorn` with it.

`apps/hosted/cloud/worker-sizes.json` holds the smaller sizes, so the size check fails if `acorn`
comes back.
