---
"@executor-js/host-cloudflare": patch
---

The Cloudflare host keeps serving after a client disconnects while the Worker is starting. Before, every later request on that isolate failed with error 1101 until Cloudflare evicted it. A start-up that fails is now retried by the next request.
