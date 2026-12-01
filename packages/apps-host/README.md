# @executor-js/apps-host

The host for new-format apps (`apps` major 2 or higher): an app is an Effect program, built
with its own Effect, run as a facet of one `AppHost` Durable Object per installed app.

- `src/worker/entry.ts`: the host Worker (`AppHost`, the `Capabilities` entrypoint, app egress).
- `src/worker/build.ts`: the build, separate from `AppHost` (on Cloud it is its own Worker).
- `src/node/`: the local host process (a second workerd), the control plane, the gateway
  backend, the wrapper around `Executor` and the forwarder for an app's own address.
