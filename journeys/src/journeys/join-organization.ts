import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const acceptCloud = {
  id: "join-organization.accept-cloud",
  feature: "organizations.join-organization",
  surface: "cloud-web",
  title: "On Cloud, someone signed in accepts an invitation and the team opens",
  instance: "cloud",
  person: "signed-in",
  proves: ["organizations.join-organization/accept"],
  checkpoints: [
    {
      id: "invited",
      behavior: "organizations.join-organization/accept",
      caption: "The invitation link asks to accept with the invited email",
    },
    {
      id: "joined",
      behavior: "organizations.join-organization/accept",
      caption: "Accepting opens the team, and its pages name it in the switcher",
    },
  ],
} as const satisfies Journey;

export const registerSelfHost = {
  id: "join-organization.register-self-host",
  feature: "organizations.join-organization",
  surface: "self-host-web",
  title: "On self-host, someone new creates an account from an invitation and signs in again",
  instance: "self-host",
  person: "signed-in",
  proves: ["organizations.join-organization/new-person-registers"],
  checkpoints: [
    {
      id: "join-form",
      behavior: "organizations.join-organization/new-person-registers",
      caption: "The invitation link offers Join Executor with a name, email and password",
    },
    {
      id: "signed-in",
      behavior: "organizations.join-organization/new-person-registers",
      caption: "Signing in again with that password shows the organization",
    },
  ],
} as const satisfies Journey;

export const alreadyMember = onBoth({
  prefix: "join-organization",
  name: "already",
  feature: "organizations.join-organization",
  title: (product) =>
    `Opening an invitation you already accepted on ${product} says you are already in`,
  proves: ["organizations.join-organization/already-member"],
  checkpoints: [
    {
      id: "already",
      behavior: "organizations.join-organization/already-member",
      caption: "The invitation says You're already in this organization",
    },
  ],
});

export const incomplete = onBoth({
  prefix: "join-organization",
  name: "incomplete",
  feature: "organizations.join-organization",
  title: (product) => `An invitation link with no invitation on ${product} asks for a new link`,
  proves: ["organizations.join-organization/incomplete-link"],
  checkpoints: [
    {
      id: "incomplete",
      behavior: "organizations.join-organization/incomplete-link",
      caption: "The page says the link is incomplete and Accept invitation is unavailable",
    },
  ],
});
