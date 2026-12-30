# Self-host repository providers

Implement operator-managed per-owner defaults and explicit per-code migration on both
self-host paths. Keep the Git backend contract and deployment state unchanged.

- [x] Share native Git and protected HTTP between local, GitHub App and Artifacts.
- [x] Persist source authority and move verified refs under the startup volume lock.
- [x] Prove each direction, failures and resumed operation with isolated Git fixtures.
- [x] Document configuration and caveats, update features and run local checks.

## Verification

All 35 local checks passed. The six-direction fixture used real Git and PGlite
with simulated provider APIs. The deliberate cutover break failed by assertion.
The storage version suite passed. A temporary Bun host returned a healthy response
and a loopback Git client cloned and pushed through the provider proxy.
Live accounts, production migration and hosted CI remain outside this PR.
