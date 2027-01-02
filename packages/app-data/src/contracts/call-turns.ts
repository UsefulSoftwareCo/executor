// external: a Durable Object has 128 MB. Cloudflare bounds what waits before the object takes a call, not what the object holds.
export const maxWaitingChars = 48_000_000;
export const startsPerConfirmation = 4;
// external: GitHub hangs up after 10 seconds, and Cloudflare keeps a request whose sender left for 30 more at most. After that the app can still save a delivery, but starts no workflow for it any more.
export const longestWaitMs = 90_000;
// external: Cloudflare gives a facet 10,000 outbound requests for its whole life (cloudflare/workerd#7572).
export const maxCallsInOneLife = 100;
// external: Cloudflare answers nobody any more once an object has ended itself.
export const answersLeaveMs = 100;
