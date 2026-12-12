import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-browser",
  kind: "invariant",
  tests: {
    "ws-ticket-auth": {
      title:
        "Cloud issues a signed WebSocket ticket with each browser session and refuses missing, tampered, expired, foreign-key, or wrong-session tickets before waking a Durable Object, and refuses a replayed ticket",
      invariant: "cloud-browser-ws-ticket-auth",
    },
    "ws-hibernation": {
      title:
        "Cloud pushes browser tool calls over a hibernatable WebSocket, rehydrates the session after Durable Object eviction, closes with 4100 on dashboard disconnect, and closes expired sockets with 4001",
      invariant: "cloud-browser-ws-hibernation",
    },
    "ws-rotation": {
      title:
        "Cloud keeps near-expiry browsers in ambiguous routing and drains a retiring socket before transferring queued work to the same logical session",
      invariant: "cloud-browser-ws-rotation",
    },
    "gateway-auth": {
      title:
        "Cloud refuses unauthenticated or limited-grant browser requests before waking a Durable Object and rejects direct DO calls without a principal",
      invariant: "cloud-browser-gateway-auth",
    },
    "lookup-unavailable": {
      title:
        "Cloud returns retryable 503 responses during credential lookup outages and keeps the browser session available when lookup recovers",
      invariant: "cloud-browser-lookup-unavailable",
    },
    "do-routing-and-persistence": {
      title:
        "Cloud routes sessions, tool calls, and dashboard disconnects to the user-and-org Durable Object and persists sticky disconnects in DO KV across re-instantiation",
      invariant: "cloud-browser-do-routing-and-persistence",
    },
    "api-host-redirect": {
      title:
        "Cloud's API role host serves the browser bridge API directly and redirects /browsers to the dashboard origin",
      invariant: "cloud-browser-api-host-redirect",
    },
  },
} as const satisfies TestFile;
