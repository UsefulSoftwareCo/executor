import { defaultToolApprovalLimits } from "../packages/sdk/src/contracts/tools.ts";
import { APPROVAL_LIFETIME_MS } from "../packages/apps-host/src/contracts/approval-lifetime.ts";

if (APPROVAL_LIFETIME_MS !== defaultToolApprovalLimits.ttlMs) {
  console.error(
    `packages/apps-host/src/contracts/approval-lifetime.ts says ${APPROVAL_LIFETIME_MS} ms, but the SDK's defaultToolApprovalLimits.ttlMs is ${defaultToolApprovalLimits.ttlMs} ms: make them equal.`,
  );
  process.exit(1);
}
console.log(`The app host's approval lifetime is the SDK's, ${APPROVAL_LIFETIME_MS} ms.`);
