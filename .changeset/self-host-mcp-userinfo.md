---
"@executor-js/host-selfhost": patch
---

Self-host now serves the advertised MCP userinfo endpoint so a proxy can resolve a live MCP access token to its current member's user id. Invalid or expired tokens are refused with 401 and removed members with 403.
