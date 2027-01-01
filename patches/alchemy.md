# Alchemy patch

`alchemy@2.0.0-beta.80.patch` changes both the published JavaScript (`lib/`)
and the Bun TypeScript entry points (`src/`). It carries:

- **Worker-safe runtime imports.** `Action`, `Apply`, `Output`, `PhysicalName`
  and `Resource` read the stack through `StackContext` instead of importing
  `Stack.ts`. The new `CloudflareRuntimeServices` module exports `Providers`
  and `CloudflareEnvironment` without loading every Cloudflare provider. The
  Cloud Worker reconciles app-domain DNS records with these at runtime.
- **DNS records.** `zoneName` skips the zone lookup for relative names, and
  `ownershipComment` marks records with the stack's instance ID so an
  interrupted create is recovered instead of adopting another owner's record.
- **Request lifetimes.** Service-binding fetches keep the inbound request's
  abort signal. Streamed responses end their request and event scopes when the
  client disconnects. A Durable Object's constructor resources belong to an
  instance scope that closes when construction fails.
- **An object's handler can outlive its answer.** `DurableObjectEventScope` gives
  a fetch handler the scope of its event, which closes in `waitUntil` after the
  answer. Effect's `toHandled` closes a handler's own scope before it hands over an
  answer that is not a stream. Cloud's chat sessions close a request with its event,
  so an answer does not wait for the work the request leaves behind.
  `apps/hosted/cloud/test/session-answers.test.ts` checks this.
- **Platform timing.** `platformSpan` records Worker and Durable Object phases
  (initialization, waits, handlers, cleanup) as native spans and
  `alchemy.phase` log records, so time before the Effect tracer exists is visible.
  A wait (`alchemy.runtime.wait`, `alchemy.do.wait`) of 0 ms logs nothing: almost
  every wait is 0 ms and Cloudflare bills each line. Cloud's `invocationSummary`
  reads a response without a wait record as a wait of 0. An initialization of 0 ms
  still logs, because the record itself marks a cold start. An `alchemy.cleanup`
  under 100 ms logs nothing either: 96 to 99% of them are. The summary reports the
  others as `executor.slow_cleanup_ms`, so that a query for the old
  `executor.cleanup_ms`, which held every cleanup, finds nothing instead of only
  the slow ones. A tail Worker's own runs log no `alchemy.response` or
  `alchemy.cleanup`: it has no tail consumer, so nothing read those two lines, a
  third of all our Workers Logs by size. Its finalizers and errors are unchanged.
- **Local Durable Object bindings.** A local Worker declares only its own
  Durable Object namespaces, not another Worker's bindings whose script name
  is still unresolved during precreate.
- **Durable Object tags after a precreate.** A new Worker that hosts a Durable
  Object class is first uploaded as a placeholder that creates the class. A
  settings read a few seconds later can lag behind that upload and show none of
  its tags; the reconcile then asked Cloudflare to create the class again, which
  it refuses ("Cannot apply new-sqlite-class migration to class ... that is
  already depended on"). One of five fresh test stages failed so on the small
  `AppOutboundRelay` Worker, which reconciles soon after its placeholder. When
  the read shows no Durable Object tag, the tags the precreate's output wrote
  are used.
- **macOS dev watching.** `Bundle.watch` on macOS rebuilds from one recursive
  `fs.watch` over the module graph's common directory instead of rolldown's
  watcher. Rolldown's FSEvents backend holds a descriptor for each watched
  directory and every ancestor up to `/`, per Worker. Cloud's local Workers
  took the dev sidecar past 10,240 descriptors, macOS `posix_spawn` refuses
  pipes above that (`OPEN_MAX`), and workerd failed with `spawn EBADF`. A load
  hook widens the watch before rolldown reads each source and records its
  stat. Changes during a build are kept and checked against the graph it
  collected, and a source whose stat changed after it was loaded rebuilds
  again, which covers edits FSEvents misses while a new stream starts.
  Renaming a directory that holds a graph file rebuilds, and so does an event
  without a file name. The watched directory's inode is polled every 500 ms:
  when it or an ancestor is moved or replaced, the graph rebuilds (a missing
  entry is reported as rolldown's own watcher does) and the watch moves to the
  nearest directory that still exists, so moving it back rebuilds again. A
  move undone between two polls keeps the inode and may send no event; the
  poll also tracks the change times of the watched directory and its
  ancestors and, when one changes, rebuilds if a source differs from what the
  last build read. Rebuilds that follow a build go through the same 50 ms
  debounce as file events, and the poll timer is unref'd.
  Plugins' `watchChange` hooks are not called; alchemy's own, which reports
  the rebuild, is the only one in use. Linux keeps rolldown's watcher. Drop
  this part when rolldown watches without per-directory descriptors on macOS.
- **One first build at a time.** `Bundle.watch` waits for its turn before a
  watcher's first build and gives it up when that build ends or fails, when
  the watcher closes or cannot start (it then reports the error), and after
  60 s at the latest: a first build that hangs keeps running, but the next one
  starts beside it and the sidecar logs a warning. A watcher closed while it
  waits leaves the queue at once. No test in this repository checks this at present. The dev sidecar starts every local Worker's watcher at once,
  and rolldown already spreads each build over every core, so seventeen Cloud
  Workers building side by side only multiplied memory: the sidecar reached
  8-10.6 GB, the kernel killed it when several local Clouds started on one
  host, and every Worker failed with `WebSocket connection failed`. One at a
  time it peaks at 4-4.7 GB and starts as fast. Rebuilds after an edit and
  deploy builds (`Bundle.build`) do not wait. Drop this part when alchemy
  bounds concurrent first builds itself.
- **Startup time on upload.** Every Worker script upload (`putWorkerScript`, which covers the
  pre-create placeholder too, and both `createScriptVersion` calls) logs the startup time
  Cloudflare measured, `startup_time_ms` from the upload response, with the bundle size, how many
  uploads this process had in flight and how long the upload took:
  `Cloudflare Worker startup: <script> startup_time_ms=223 (3.33 MB, 13 uploads in flight, ...)`.
  beta.80 decoded `startup_time_ms` and dropped it.
- **Re-sending an upload refused for startup CPU (stopgap).** When Cloudflare refuses a script
  upload for startup CPU, the same upload is sent again after 2 s, at most three attempts in all.
  Only a `ScriptStartupError` whose message reads `Script startup exceeded CPU time limit` counts:
  Cloudflare uses error 10021 for other script validation failures too, such as a Worker that
  throws while it starts, and the client maps each of them to that class; any other error, 10021
  or not, fails at once as before. Only the script upload path (`putWorkerScript`) can re-send:
  `createScriptVersion` declares no `ScriptStartupError`, so a refusal there arrives as a plain
  `CloudflareError` and fails as before. Each refusal logs
  `Cloudflare Worker startup refused: ... Cloudflare refused <script> (<size>) with <n> uploads in
  flight after <t> ms, attempt <k> of 3; ...`, and the third fails the deploy with a message
  ending `Refused on all 3 attempts.` A process that uploaded anything prints
  `Cloudflare Worker startup summary: <n> upload attempts, <r> refused ..., <s> re-sent, <f>
  Workers refused on all 3 attempts.` when it exits; in GitHub Actions, a deploy with any refusal
  also writes it as a warning annotation on the run page. No test in this repository checks this at present. This keeps a refusal from leaving a deploy
  half-applied: on November 12 production's MCP server Worker stayed on its previous version for
  six minutes beside the other Workers' new ones. It does not fix the cause, which is startup too
  close to Cloudflare's 1 s limit (`notes/cloud-latency.md`). Remove it when the API and MCP
  server Workers read under 350 ms for a week.
- **State store probe.** A `/version` probe of the Cloudflare state store
  that still fails after its retries, or a failed workers.dev subdomain
  lookup, fails the run. beta.80 read either as "no store", and with `--yes`
  (every deploy and preview job) bootstrapped a new store over the live one.
  That replaced `AlchemyStateStoreEncryptionKey` and made every stored entry
  unreadable. The store now counts as missing only when the probe gets a 404
  and Cloudflare reports no `alchemy-state-store` Worker. Upstream beta.85
  behaves the same way; drop this part when upgrading to it.
- **State recovery.** `ALCHEMY_RECOVER_INSTANCE_IDS` is a JSON object from
  `<stack>/<stage>/<fqn>` to an instance ID. Where Alchemy would mint an ID
  for a resource that has no state (the cold-start adoption read and the
  create), it uses that one instead. A generated physical name ends with the
  first 16 base32 characters of its resource's instance ID, so a deploy whose
  records were lost can name every resource exactly as before and adopt it.
  Without the IDs it creates new Workers beside the live ones, and their new
  Durable Object namespaces are empty. Derive each ID from the live name by
  decoding those 16 characters (80 bits) and padding with zero bytes; accept
  it only when recomputing the name from the stack, logical ID, stage and
  suffix gives the live name exactly. Pass it through the Deploy workflow's
  `recover_instance_ids` input after deleting the unreadable records, which
  also adds `--adopt`. Resources Alchemy cannot read back are created again:
  `Random` values, PlanetScale roles, Axiom API tokens and monitors. Remove
  this part once no stage needs recovering.

- **Effect 4.1 crypto services.** beta.80 is built for Effect 4.0 and reads the
  `effect/Crypto` module, which Effect 4.1 removed. The patch carries upstream
  beta.85's version of the three modules that used it: `Auth/OAuthFlow` takes its
  random bytes and PKCE digest from `SecureRandom` and `Digest`,
  `Util/PlatformServices` adds the Web Crypto layers that the platform services no
  longer include, and `Stack` and the declarations that named `Crypto` name those
  two services. Alchemy stays on beta.80 because beta.84 moved every provider into
  its own package and beta.85 moves the shared Cloudflare state store to version
  8, after which a deploy from beta.80 is refused; see
  [the upgrade note](../notes/effect-mcp.md#alchemy-on-effect-41). Drop this part
  with the move to beta.85 or later.

- **Worker platform services.** `WorkerBridge` gave every Worker
  `NodeServices.layer`: Node's file system, child process, terminal, stdio and
  path services, about 40 KB of each upload. No Executor Worker calls the first
  four, and Effect 4.1 made them larger. A Worker now gets Node's path service
  and `FileSystem.layerNoop({})`, a file system in which every call fails, which
  Effect's `HttpPlatform` needs in order to build. A Worker that asks for a
  child process, terminal or stdio service fails with a missing service. Code
  that also runs while planning a deploy still gets the real services there.
  This is what kept the Workers inside their upload budgets on Effect 4.1
  (`src/infrastructure/worker-build.ts` in `apps/hosted/cloud`); upstream beta.85
  still provides all five.

- **Local Artifacts.** With `ALCHEMY_LOCAL_ARTIFACTS` set, `RuntimeBindings`
  maps an Artifacts binding to the runtime's local namespace instead of the
  remote service. The runtime side is in the Cloudflare runtime patch;
  [alchemy-local-artifacts.md](alchemy-local-artifacts.md) explains both.
  Deploys are unchanged.
- **Keep `props.build` plugins during `diff`.** `LiveWorkerProvider.diff` calls
  `stripEffects(desired)` before `hasChanged`, which also replaced function-valued
  Rolldown plugin hooks inside `props.build` with `undefined` and cached the
  un-plugged bundle in `Artifacts.cached("build")` whenever metadata was unchanged
  (skipping `uploadedModules` chunk pruning). `hasChanged` now receives
  `desired.build` intact.
- **Worker, Durable Object, and HTTP fast path.** `WorkerBridge` and
  `DurableObjectBridge` assemble each event's `Context` directly with
  `Context.add` / `Context.merge` and `Effect.runPromiseExitWith` instead of
  building a per-request 6-node `Layer` graph (`DurableObjectBridge` also
  caches `fromDurableObjectState` and the static base `Context` per instance).
  `TelemetryRuntime` caches isolate contexts whose `fromBoundConfig` resolves
  to an empty layer in a `WeakSet`, skipping the seven per-request `Config`
  lookups on warm requests. `HttpServer` runs `EffectHttp.toHandled` inline on
  the current fiber (no `forkScoped` or `Deferred`), lazily attaches the
  `AbortSignal` listener only for genuine streams, and skips `Stream.onExit` /
  `Stream.interruptWhen` wrapping on zero-copy `HttpServerResponse.fromWeb`
  bodies (`Symbol.for("effect/http/HttpServerResponse/webStream")`). Both
  bridges also skip scheduling a `waitUntil` scope-close timer when the request
  scope has no finalizers.

Upstream beta.80 now provides what the beta.79 patch also carried: storing a
no-op resource before signalling dependents
([alchemy-run/alchemy#1717](https://github.com/alchemy-run/alchemy/issues/1717)),
ignoring only missing DNS records on delete and read, and credential-free local
Worker, R2, Hyperdrive and Workflow providers. Local identities now come from
`CLOUDFLARE_ACCOUNT_ID`, a configured profile, or a fixed local account in CI.

Upstream beta.80 also changed workflow step failures. The engine retries a step
only when it fails with an `Effect.fail` value it can serialize. A defect, an
interruption or failure data it cannot serialize (such as an error with a
`message` getter) ends the workflow with `NonRetryableError`. beta.79 retried
defects, and Executor's provisioning, app workflow and organization removal
steps used to die. They now fail with typed errors, so their configured retries
still apply; an app's `NonRetryableError` remains a defect.

Do not use `bun patch --commit` to regenerate this patch. It previously
dropped a trailing `};` from an unrelated no-newline-at-EOF hunk. Preserve
existing sections byte-for-byte, append targeted diffs manually, and compare
patched installs outside the intended files.

When upgrading, port each part onto the new release by hand and check it
against upstream changes. Context-free application of the old patch misplaced
local-provider hunks into live providers during the beta.80 upgrade.
