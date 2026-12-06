# Alchemy: local Artifacts

`alchemy dev` (beta.80, and every release up to beta.87 and `main` on
2026-11-25) maps an Artifacts binding to the real service only
(`Artifacts.remote` in `RuntimeBindings`). Locally the lab's Cloud therefore
answered an app's history with `503 SourceError reason=git`. Cloudflare's own
simulator ships in Miniflare 5 (`miniflare@5.20261104.0-beta` and later,
wrangler 4.16x); these patches run it inside alchemy's local runtime. Nothing
here changes a deploy: both changes are in the dev runtime, and they do
nothing unless `ALCHEMY_LOCAL_ARTIFACTS` is set.

## What the patches carry

- **`alchemy@2.0.0-beta.80.patch`** (`RuntimeBindings`, `lib/` and `src/`): an
  `artifacts` binding becomes `Artifacts.local` when
  `Artifacts.enabled()`, otherwise `Artifacts.remote` as before.
- **`@alchemy.run/cloudflare-runtime@2.0.0-beta.80.patch`**
  (`bindings/artifacts/LocalArtifacts`, `bindings/Artifacts`,
  `RuntimeServices`, `src/` and `dist/`): the `LocalArtifacts` plugin, in
  `layerLocalBindings`.
  - `ALCHEMY_LOCAL_ARTIFACTS` names a Miniflare 5 package directory. The plugin
    reads its `dist/src/workers/artifacts/binding.worker.js` and
    `wrapped-binding.worker.js` and starts its
    `dist/src/plugins/artifacts/git-sidecar.js` (a Node worker thread that
    serves `git http-backend`; it needs Git 2.32 or newer on `PATH`). The files
    run unchanged and are wired the way Miniflare's `createLocalNamespaceRuntime`
    wires them: a namespace service with its Durable Object on disk under the
    runtime's storage (`artifacts/<namespace id>/metadata`, repositories under
    `.../git`), the Git backend as an external service with its secret header,
    the binding as a wrapped binding, and a Git socket on a loopback port.
  - Alchemy runs each Worker in its own workerd process, and Executor's Git
    client builds the Cloudflare remote itself
    (`https://<account>.artifacts.cloudflare.net/git/<namespace>/<repo>.git`)
    in the Workers that read and write sources (Api among them), not in the
    Worker that holds the binding (`ArtifactsCredentials`). So
    every local Worker's `globalOutbound` is a router that sends requests for
    `*.artifacts.cloudflare.net/git/...` to one loopback gateway in the dev
    process, and passes every other `fetch()` to the internet service.
    `connect()` passes straight through (`connect_pass_through`; workerd runs
    with `--experimental`), so Hyperdrive and other TCP sockets are
    untouched. The gateway forwards `/git/<namespace>/...` to the Git socket
    of the process hosting that namespace; the port is recorded each time that
    process starts. A repository's `remote` is the gateway's address.
  - A namespace belongs to the first Worker that binds it; a second Worker
    binding it fails with `ConfigError`, because both processes would open one
    Durable Object store.
- **`lab/vendor/miniflare-artifacts-5.20261123.1-beta.tgz`**: the three files,
  byte for byte from `miniflare@5.20261123.1-beta` (registry integrity
  `sha512-o2a+xv6Ug144FgUJm7ciSWMiI7R0OH0svGCfqb1+6l9cUfZebc6YMWIK43PeyzWr3x6BLq2j4O9i8BsKk055oA==`,
  MIT), with a `package.json` that only sets `"type": "commonjs"` for the
  sidecar. `startCloud` unpacks it into the instance directory and sets
  `ALCHEMY_LOCAL_ARTIFACTS`, so `bun run test:hosted` and `hosted:cloud:dev`
  use local Artifacts. `alchemy dev` run by hand (`hosted:cloud:dev:1password`)
  still uses the real service. Vendoring keeps a second workerd (155 MB) and
  sharp out of every install; Miniflare 5 depends on both.

To refresh the files, `npm pack miniflare@<version>`, check its integrity
against `npm view miniflare@<version> dist.integrity`, copy the three paths
into `miniflare-artifacts/` beside that `package.json`, and pack with
`tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - miniflare-artifacts | gzip -n -9`.
Update the file name in `lab/src/implementation/cloud.ts`.

## What still differs from Cloudflare

- The account in the hostname is not checked; any `*.artifacts.cloudflare.net`
  host reaches the local namespace.
- A rejected token gets `401 Invalid Artifacts token`; Cloudflare also answers
  `403 Invalid or expired token`, which the Git client treats the same way.
- Repositories are created at once; Cloudflare can answer "currently being
  created", which `ArtifactsTokenCoordinator` retries.
- Repository events are not delivered to Workflows (the stack subscribes to
  none), and import from a remote URL needs the network.
- Commit times come from Git (seconds); limits other than the 32 MiB blob
  check are not enforced.

## Drop it

When alchemy runs Artifacts locally itself, drop both patch parts, the
tarball and the `ALCHEMY_LOCAL_ARTIFACTS` line in `startCloud`. Moving to that
release is an alchemy upgrade, so the state store note in
[alchemy.md](alchemy.md) applies.
