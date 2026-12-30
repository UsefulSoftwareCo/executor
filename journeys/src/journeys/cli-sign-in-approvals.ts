import type { Journey } from "../contracts/journey.ts";

export const approveInBrowserCloud = {
  id: "cli-sign-in.browser-approve-cloud",
  feature: "approvals.agent-approvals",
  surface: "cli",
  browser: "cloud-web",
  instance: "cloud",
  person: "signed-in",
  title:
    "Signed in to Cloud with approvals in the browser, a call that needs approval is approved on its page and executor resume finishes it",
  proves: ["approvals.agent-approvals/approve-in-browser"],
  checkpoints: [],
} as const satisfies Journey;
