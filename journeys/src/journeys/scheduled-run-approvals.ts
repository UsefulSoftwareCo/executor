import type { Journey } from "../contracts/journey.ts";

export const approve = {
  id: "scheduled-run-approvals.approve",
  feature: "approvals.scheduled-run-approvals",
  surface: "local-web",
  title: "Approving a scheduled run saves the answer and the run continues",
  instance: "local",
  proves: ["approvals.scheduled-run-approvals/approve"],
  checkpoints: [
    {
      id: "saved",
      behavior: "approvals.scheduled-run-approvals/approve",
      caption: "Approving says the response was saved and the run continues",
    },
    {
      id: "left-list",
      behavior: "approvals.scheduled-run-approvals/approve",
      caption: "The run is no longer waiting",
    },
    {
      id: "completed",
      behavior: "approvals.scheduled-run-approvals/approve",
      caption: "The approved call wrote its note",
    },
  ],
} as const satisfies Journey;

export const decline = {
  id: "scheduled-run-approvals.decline",
  feature: "approvals.scheduled-run-approvals",
  surface: "local-web",
  title: "Declining a scheduled run saves the answer, and it cannot be answered again",
  instance: "local",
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
  id: "scheduled-run-approvals.waiting-list",
  feature: "approvals.scheduled-run-approvals",
  surface: "local-web",
  title: "Approvals says nothing is waiting, then lists a scheduled run that needs review",
  instance: "local",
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
