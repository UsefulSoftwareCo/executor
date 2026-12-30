import type { Journey } from "../contracts/journey.ts";

export const decline = {
  id: "hosted-scheduled-approvals.decline-cloud",
  feature: "approvals.scheduled-run-approvals",
  surface: "cloud-web",
  title: "On Cloud, declining a scheduled run saves the answer, and it cannot be answered again",
  instance: "cloud",
  person: "signed-in",
  proves: [
    "approvals.scheduled-run-approvals/decline",
    "approvals.scheduled-run-approvals/already-answered",
  ],
  checkpoints: [
    {
      id: "saved",
      behavior: "approvals.scheduled-run-approvals/decline",
      caption: "Declining says the response was saved",
    },
    {
      id: "answered",
      behavior: "approvals.scheduled-run-approvals/already-answered",
      caption: "Opening the answered request again cannot answer it",
    },
    {
      id: "unchanged",
      behavior: "approvals.scheduled-run-approvals/decline",
      caption: "The declined call wrote nothing",
    },
  ],
} as const satisfies Journey;

export const waitingList = {
  id: "hosted-scheduled-approvals.waiting-list-cloud",
  feature: "approvals.scheduled-run-approvals",
  surface: "cloud-web",
  title:
    "On Cloud, Approvals says nothing is waiting, then lists a scheduled run that needs review",
  instance: "cloud",
  person: "signed-in",
  proves: ["approvals.scheduled-run-approvals/waiting-list"],
  checkpoints: [
    {
      id: "nothing-waiting",
      behavior: "approvals.scheduled-run-approvals/waiting-list",
      caption: "With no run waiting, Approvals says so",
    },
    {
      id: "waiting",
      behavior: "approvals.scheduled-run-approvals/waiting-list",
      caption: "A scheduled run that needs approval is listed for review",
    },
  ],
} as const satisfies Journey;
