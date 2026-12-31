import type { OtlpLogger } from "effect/observability";

type ResourceLogs = OtlpLogger.LogsData["resourceLogs"][number];

export const securityAuditMessage = "security.audit";

const keptFields = new Set([
  "audit.action",
  "audit.outcome",
  "audit.failure",
  "audit.target.kind",
  "audit.target.id",
  "audit.app",
  "audit.decision",
  "audit.method",
  "audit.purpose",
  "audit.role",
  "audit.route",
  "audit.scope",
  "auth.credential.id",
  "auth.credential.kind",
  "auth.failure.reason",
  "auth.impersonated_by",
  "client.address",
  "cloudflare.as_organization",
  "cloudflare.asn",
  "executor.organization.id",
  "executor.user.id",
  "geo.country.iso_code",
]);

export const securityAuditLogs = (batch: ReadonlyArray<ResourceLogs>): Array<ResourceLogs> =>
  batch.flatMap((resource) => {
    const scopeLogs = resource.scopeLogs.flatMap((scope) => {
      const logRecords = (scope.logRecords ?? [])
        .filter(({ body }) => body?.stringValue === securityAuditMessage)
        .map((record) => ({
          ...record,
          attributes: record.attributes.filter(({ key }) => keptFields.has(key)),
        }));
      return logRecords.length === 0 ? [] : [{ ...scope, logRecords }];
    });
    return scopeLogs.length === 0 ? [] : [{ ...resource, scopeLogs }];
  });
