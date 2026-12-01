# Approvals and questions from the app host: what a hosting flavour must wire

The app host creates two kinds of pause for a new-format app, and keeps both itself. A flavour
(local, self-host, Cloud) only has to route them; it must never answer them from its own stores.

## What the app host creates

- **Approval** (`apr_…`). `askFirst` in `src/node/gateway.ts`: a tool that is not read-only pauses
  before it runs. The row is in `apps_host_approvals` (migrations `7_approvals`,
  `9_approval_issuer`): app, deployment, tool, input, the caller's identity, the **issuer** from
  `ToolInvocationOptions.issuer`, and an expiry (15 minutes, `defaultToolApprovalLimits`). It is
  claimed once: a second answer gets `already-consumed`.
- **Question** (`elc_…`). A tool that asks for input through MCP. While Executor runs, the MCP
  layer holds it in memory as for today's apps. For `call`, the app host also keeps a row in
  `apps_host_questions` (`8_questions`), bound to the MCP caller key plus user and organization,
  single use, kept 24 hours, so `resume` can send the call again after a restart. A paused
  `execute` or batch `call` answers after a restart that its program was lost.

## What a flavour must wire

1. **The MCP backend is `appsHostBackend(executor, backend, options)`, and every wrapper around it
   forwards these members unchanged:**
   - `callTool` with its `options` (`elicitation`, `issuer`): the app host reads `issuer` and the
     MCP call context (`CurrentMcpCall`, provided by the MCP layer) from them.
   - `resumeInvocation`, routed by `request.invocation.app`: for a new-format app it must reach
     the app host's `resumeInvocation`, never `executor.tools.resume`. This is the path `resume`
     takes, and the path the MCP layer takes for itself in automatic mode (`approveNow`) and inside
     `execute`.
   - `acceptsUnlistedTools` and `resumeLostQuestion`. They are optional, so a wrapper that rebuilds
     the backend member by member (a delegating backend, `restrictMcpBackend`, an extension) drops
     them silently; local had to add both to its delegating backend
     (`apps/local/server/src/implementation/mcp.ts`).
2. **`options.caller` returns the same `user.id` and `organization.id` for the same person every
   time.** An approval is refused (`context-changed`) and a stored question is not found when the
   caller who answers is not the caller who was asked.
3. **A host view that reviews or resumes approvals routes new-format ids to the app host:**
   `tools.approval` → `newFormatApproval(executor, requestId)` (returns invocation, expiry and
   issuer), `tools.resume` → the gateway's `resumeInvocation`. Anything it does not find there goes
   to `executor.tools.approval` / `executor.tools.resume` as before. Local's dashboard does this in
   `src/node/dashboard-view.ts`; it also passes `issuer` when it runs a tool and refuses to review
   a request it did not issue, as for today's apps.
4. **Pass `issuer` on every call your host makes on a person's behalf** (dashboard runs,
   schedules), exactly as for today's apps, so the review can check it.

## What the flavour's own approval store must not do

- Must not create its own approval for a call to a new-format app: the app host has already
  decided. A second policy in front of `callTool` asks twice.
- Must not answer `ToolApprovalNotFound` for an `apr_…` id before asking the app host: its store
  does not hold app-host approvals.
- Must not consume, prune or list app-host approvals as its own. Pending new-format approvals are
  not in the flavour's approvals list today; showing them there is not built.

## What is logged

- Each call that reaches the app is a records row in the app's own host object (kind `tool`, the
  caller, `via`, the MCP reference), readable at `/api/apps/:app/records/calls`.
- The MCP layer records issued and ended interaction ids through `InteractionRecords` where a
  flavour provides it (Cloud), for app-host ids as for today's.

## Scenarios that prove it

| What                                                                 | Scenario                                                                                |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Approval through `call` and `resume`                                 | `localAppsHostChangingTools`, `localAppsRecords`, `localAppsPages`, `selfHostAppsHost*` |
| Approval inside `execute`, and in automatic mode with no prompt      | `localAppsHostApprovalPaths`                                                            |
| Dashboard review with issuer                                         | `localAppsDashboard`                                                                    |
| Question through `call` and `execute`                                | `localAppsHostQuestions`                                                                |
| Question after a restart, caller binding, single use, lost `execute` | `localAppsHostQuestionsRestart`                                                         |

Self-host must pass the same scenarios on its own wiring; `localAppsHostApprovalPaths` is the one
that catches a `resumeInvocation` routed to the flavour's own store.
