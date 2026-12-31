import { AsyncLocalStorage } from "node:async_hooks";
import type { SecurityAuditEvent, SessionObserver } from "@executor-js/hosted-server";
import type { AuditSession } from "./auth-audit.ts";
import { adminRoute, failureOf } from "./auth-audit-vocabulary.ts";

const prefix = "/api/auth/admin/";
const rateLimited = 429;

export const adminAudit = (
  record: (event: SecurityAuditEvent, session: AuditSession | undefined) => Promise<void>,
) => {
  const requests = new AsyncLocalStorage<{ caller?: AuditSession }>();
  const onSessionFound: SessionObserver["onSessionFound"] = ({ session, user }) => {
    const request = requests.getStore();
    if (request !== undefined)
      request.caller = { id: session.id, user: user.id, impersonatedBy: session.impersonatedBy };
  };
  return {
    onSessionFound,
    // external: Refusals are recorded here.
    observe: async (request: Request, handle: () => Promise<Response>) => {
      const { pathname } = new URL(request.url);
      if (!pathname.startsWith(prefix)) return handle();
      const seen: { caller?: AuditSession } = {};
      const response = await requests.run(seen, handle);
      if (response.status >= 400 && response.status !== rateLimited)
        await record(
          {
            action: "admin.request",
            outcome: "failure",
            failure: failureOf(String(response.status)),
            detail: { route: adminRoute(pathname.slice(prefix.length)) },
            user: seen.caller?.user,
          },
          seen.caller,
        );
      return response;
    },
  };
};
