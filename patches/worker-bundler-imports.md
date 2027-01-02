# Import-driven Worker dependencies

Executor links `apps/*` from the selected package's Worker snapshot, or the host
snapshot when the app does not declare a framework version.
Generated portable app manifests also declare optional framework peers for the
Node runtime. Installing all those declarations before a Cloud compile fetched
and unpacked packages the compiler never imported.

The pinned worker-bundler patch adds `CreateAppOptions.installDependencies`,
which defaults to the previous eager behavior. Executor sets it to false and
supplies an esbuild resolver that installs declared npm packages when a reachable
import needs them. The existing installer still resolves package versions,
transitive dependencies and binary assets. The existing resolver still handles
package exports and build conditions. Installation is serialized per build;
there is no cross-request dependency or credential cache.

The virtual filesystem resolves package exports with each esbuild entry's
conditions. The app compiler sets `workerd` and `worker` for runtime code and
overrides them with `browser` for UI entries. The resolver supplies `import` for
scripts and `style` for CSS imports. The `unsafe` option in `resolve.exports`
keeps the resolver from adding `node` implicitly. The `default` export remains
available on both targets.

The installer receives a narrow view of the root manifest for the selected
package. The compiler and retained source receive the original manifest, so an
app that imports its own package.json sees its original declarations. Framework
imports use that selected snapshot. Browser dependencies and bare WASM imports go
through the same resolver before the existing browser/WASM plugins.

`installDependencies` also accepts `transitive: false` for a selected `apps`
archive whose Worker runtime is self-contained. It still resolves and downloads
that exact package through the normal registry or HTTP tarball path. Ordinary
imports retain recursive dependency installation. Both options default to the
previous behavior for other consumers. The patch retains binary-WASM support.
Recheck these options and the pinned plugin hook when updating worker-bundler.

## Build memory

The compiler is a Worker isolate with Cloudflare's memory limit, shared by two
admitted builds. The patch reduces what a build holds:

- Tarballs stream through gunzip and the tar reader one entry at a time; neither
  the compressed nor the unpacked archive is held whole.
- Installs keep only files a bundle can read. Source maps, `.d.ts`/`.d.mts`/`.d.cts`,
  Markdown and README/CHANGELOG/LICENSE files are skipped. `fetchPackageFiles`
  keeps everything for its other caller, the TypeScript language service, which
  reads `.d.ts` libraries.
- One install unpacks at most three tarballs at once.
- esbuild's Go heap grows to its largest build and never shrinks. The bundler
  stops the esbuild service whenever no bundle is running and starts a fresh
  instance from the compiled module for the next one.

Outside the patch, UI chunks built only from installed packages ship without
source maps (`worker-browser-build.ts`), and the API retries a compile once after
a memory failure, which a fresh isolate then runs alone (`runtime.ts`).

On a test stage, a borderline build (a React UI with a 4 MB prebuilt bundle) failed
after earlier large builds and alongside a concurrent one; with the fresh esbuild
instance and the retry it passed every run. Builds that need far more memory, such
as `@pierre/diffs` with Shiki's full grammar set or TypeScript with
`lucide-react`, still exceed the limit: most of their memory is esbuild's own
parse of hundreds of modules. Lowering Go's `GOGC` saved little, and storing the
filesystem as bytes would save about 14% of its 31 MB.

Live Cloud checks cover direct npm imports, importing the original manifest,
unused declarations, a public MCP import and tool call, a WASM round trip, and a
React browser build. Timing comparisons are in `notes/install-latency.md`.

The resolver also stops falling back to a package's `main` entry for a subpath
import. Without an `exports` field, `ajv/dist/compile/codegen` otherwise loaded
`ajv/dist/ajv.js`, so `ajv-formats`, and with it direct imports of the MCP
SDK client, failed while the Worker loaded. A subpath now resolves to its own
file or directory index. 0.2.5 still has the fallback.

`#` specifiers from package.json `imports` never reach that resolver: it leaves
a name it cannot place external. `packages/sdk/src/implementation/package-imports.ts`
maps them first in every app build, with the build's conditions plus `production`,
and passes the target back through the build's resolvers.

A build that ran out of memory is built once more, lean (`compileWorkerApp`'s `lean`), with no
server source map. Self-host and Local never ask for it. Overlapping builds share the esbuild
service and the Worker's memory, so a lean build waits for the builds already running and no other
starts until it ends (`build-admission.ts`). A build that outlives its 50 second lease no longer
counts as running.

Measured on Cloudflare with synthetic apps of 443 files, one build at a time in a Worker. The point
where memory runs out varies between runs, and depends on the code as well as its size:

| TypeScript | Normal builds passed | Lean builds passed |
|---|---|---|
| 5.1 MB | 0 of 13 | 12 of 13 |
| 5.4 MB | 0 of 10 | 5 of 10 |
| 5.7 MB | 0 of 7 | 5 of 7 |
| 6.1 MB | 0 of 7 | 0 of 7 |
| 6.4 MB | 0 of 7 | 5 of 7 |

Apps for apps 2 and later build in the `AppsBuilder` Worker, one at a time. There, the preview takes
the most memory: its bundle compiles all of Effect, React and the app from their separate files.
esbuild's heap at its largest, for the apps in `packages/apps-next/test-apps`:

| Bundle | Memory |
|---|---|
| Server code of a small app | 24 to 32 MB |
| Its page | 12 MB |
| Its preview | 177 MB |
| Server code of 200 files and 3.4 MB of TypeScript | 148 MB |

Minifying less, leaving out the metafile or marking Effect free of side effects left the preview
between 170 and 204 MB. So a build that ran out of memory is made once more without the preview
(`x-executor-build-lean`), and the deploy warns that the listing shows none. An app without a preview
builds the same way again, in a new isolate. Moving data from `.ts` into `.json` files saves nothing
there (131 and 130 MB for 4.6 MB of data).

Do not give esbuild's Go heap a soft limit (`GOMEMLIMIT`). A lean build once had one of 80 MiB.
Near what a build needs, Go collects almost without pause: a 2.7 MB app that builds in 3 seconds
without a limit ran into the Worker's 30 second CPU limit with it, and took 96 seconds when allowed
more. Limits from 100 to 200 MiB either did the same or still ran out of memory.
