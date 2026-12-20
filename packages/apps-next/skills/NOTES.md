# Notes for whoever maintains the authoring skill

Not part of the skill: nothing here is served to authors.

- The test apps (Gmail and Google Calendar, X direct messages, the
  Friday digest) live under `packages/apps-next/test-apps/` as real app directories, and
  scenarios deploy them with `readAppDirectory`. Their tests are the best
  samples of `apps/testing` there are; quote from them when a page needs one.
- Every code block in `app-authoring/` is quoted from `app-authoring/samples/`
  by `testing/skill-samples.ts`; the samples typecheck as an author's project
  (`testing/author-setup.ts`) and their `*.test.ts` run in `apps-next:test`.
- To point a test app's provider at a stand-in, a scenario rewrites the one
  module that names the provider's endpoints (`google.ts`, `x-endpoint.ts`)
  before it deploys the directory. Keep the endpoints in one module for that
  reason; the author's pages do not mention it.
- Running a local Executor from a checkout, for whoever checks deploy.md:
  - `bun run server` serves through the `portless` proxy
    (`https://local.<checkout>.executor.localhost:5394`). Where that proxy
    answers 500 to everything, app sign-in redirects fail; run the server on
    loopback without it instead:
    `bun run apps:build && bun run telemetry:build && EXECUTOR_PORT=4791 node --import ./scripts/local-dev.ts apps/local/server/src/main.ts`
    (its address is in the `Local server ready` log line).
  - The CLI takes the loopback address with `EXECUTOR_API_KEY` from
    `.local/dev/keys.json`; MCP is served at the proxy address.
  - Pairing, and any dashboard page, is blank until the local web app is
    built: `bun run web:build`.
