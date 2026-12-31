# Cloudflare runtime: debug port only where it is used

`@alchemy.run/cloudflare-runtime` opens workerd's debug port for every Worker it
starts. Only its dev registry uses that port, to connect Workers that run in
separate local processes. The patch adds `EnableDebugPort` (in
`src/core/Plugin.ts`), off by default:

- `layerRuntime`, which `alchemy dev` uses for local Cloud, turns it on.
- `layerLocalRuntime`, which Local's app engines use, leaves it off. The Worker
  is then not written to the dev registry.

`apps/local/server/test/listening-ports.test.ts` checks that each app engine
listens on one port. Drop this part when the library opens the port only on
request.
