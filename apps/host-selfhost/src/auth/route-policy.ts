// ---------------------------------------------------------------------------
// Who may call each Better Auth route mounted under `/api/auth`.
//
// Better Auth mounts every route its plugins define. Each is listed here with the
// access it needs, and a route that is NOT listed is refused, so a plugin or an
// upgrade cannot open one unnoticed (route-policy.node.test.ts compares this
// table with the routes that are actually mounted).
//
//   open       anyone. The route does its own checks.
//   session    any signed-in user, member or not: what someone needs to see who
//              they are, sign out, or join.
//   member     a current member.
//   memberOrAnonymous  as `member`, but a signed-out caller reaches the route,
//              which sends them to sign in.
//   admin      a current owner or admin, in addition to Better Auth's own check.
//   grant      exchanges a code or token for credentials. No session; the person
//              the credentials are FOR must be a current member.
//   server     only called from this server's own code.
//   off        not used by self-host.
// ---------------------------------------------------------------------------

export type RoutePolicy =
  | "open"
  | "session"
  | "member"
  | "memberOrAnonymous"
  | "admin"
  | "grant"
  | "server"
  | "off";

export const ROUTE_POLICIES: Readonly<Record<string, RoutePolicy>> = {
  // How Better Auth names every function it never mounts (`addMember`, …).
  "/": "server",

  // Service and discovery
  "/ok": "open",
  "/error": "open",
  "/.well-known/oauth-authorization-server": "open",
  "/.well-known/oauth-protected-resource": "open",

  // Signing in and joining
  "/sign-in/email": "open",
  "/sign-in/oauth2": "open",
  "/oauth2/callback/:providerId": "open",
  "/sign-up/email": "open",
  "/get-session": "open",
  "/sign-out": "open",
  "/organization/get-invitation": "session",
  "/organization/list-user-invitations": "session",
  "/organization/accept-invitation": "session",
  "/organization/reject-invitation": "session",

  // CLI device sign-in and MCP clients
  "/device/code": "open",
  "/device": "memberOrAnonymous",
  "/device/approve": "member",
  "/device/deny": "member",
  "/device/token": "grant",
  "/mcp/register": "open",
  "/mcp/authorize": "memberOrAnonymous",
  "/oauth2/consent": "member",
  "/mcp/token": "grant",
  "/mcp/get-session": "server",

  // The caller's own account
  "/account-info": "member",
  "/change-email": "member",
  "/change-password": "member",
  "/delete-user": "member",
  "/get-access-token": "member",
  "/link-social": "member",
  "/list-accounts": "member",
  "/list-sessions": "member",
  "/oauth2/link": "member",
  "/refresh-token": "member",
  "/revoke-other-sessions": "member",
  "/revoke-session": "member",
  "/revoke-sessions": "member",
  "/unlink-account": "member",
  "/update-session": "member",
  "/update-user": "member",
  "/verify-password": "member",
  "/api-key/create": "member",
  "/api-key/delete": "member",
  "/api-key/get": "member",
  "/api-key/list": "member",
  "/api-key/update": "member",

  // The organization. Better Auth checks the caller's role on each of these.
  "/organization/cancel-invitation": "member",
  "/organization/check-slug": "member",
  "/organization/create": "member",
  "/organization/delete": "member",
  "/organization/get-active-member": "member",
  "/organization/get-active-member-role": "member",
  "/organization/get-full-organization": "member",
  "/organization/has-permission": "member",
  "/organization/invite-member": "member",
  "/organization/leave": "member",
  "/organization/list": "member",
  "/organization/list-invitations": "member",
  "/organization/list-members": "member",
  "/organization/remove-member": "member",
  "/organization/set-active": "member",
  "/organization/update": "member",
  "/organization/update-member-role": "member",

  // Instance administration
  "/admin/ban-user": "admin",
  "/admin/create-user": "admin",
  "/admin/get-user": "admin",
  "/admin/has-permission": "admin",
  "/admin/list-user-sessions": "admin",
  "/admin/list-users": "admin",
  "/admin/remove-user": "admin",
  "/admin/revoke-user-session": "admin",
  "/admin/revoke-user-sessions": "admin",
  "/admin/set-role": "admin",
  "/admin/set-user-password": "admin",
  "/admin/unban-user": "admin",
  "/admin/update-user": "admin",
  "/admin/impersonate-user": "off",
  "/admin/stop-impersonating": "off",

  // Self-host sends no email and configures no built-in social provider.
  "/callback/:id": "off",
  "/delete-user/callback": "off",
  "/request-password-reset": "off",
  "/reset-password": "off",
  "/reset-password/:token": "off",
  "/send-verification-email": "off",
  "/sign-in/social": "off",
  "/verify-email": "off",
};
