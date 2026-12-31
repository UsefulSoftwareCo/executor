import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const passwordSelfHost = {
  id: "web-sign-in.password-self-host",
  feature: "sign-in.web-sign-in",
  surface: "self-host-web",
  title: "On self-host, a wrong password is refused and the right one signs in",
  instance: "self-host",
  person: "signed-in",
  proves: ["sign-in.web-sign-in/password-sign-in"],
  checkpoints: [
    {
      id: "wrong-password",
      behavior: "sign-in.web-sign-in/password-sign-in",
      caption: "A wrong password leaves the form showing an error",
    },
    {
      id: "signed-in",
      behavior: "sign-in.web-sign-in/password-sign-in",
      caption: "The right password signs in; the organization's Groups page opens",
    },
  ],
} as const satisfies Journey;

export const otherAddressSelfHost = {
  id: "web-sign-in.address-self-host",
  feature: "sign-in.web-sign-in",
  surface: "self-host-web",
  title:
    "On self-host, signing in at another address names the one that accepts it and links there",
  instance: "self-host",
  person: "signed-in",
  proves: ["sign-in.web-sign-in/sign-in-at-another-address"],
  checkpoints: [
    {
      id: "refused",
      behavior: "sign-in.web-sign-in/sign-in-at-another-address",
      caption: "Sign-in at another address is refused and names the configured address",
    },
    {
      id: "signed-in",
      behavior: "sign-in.web-sign-in/sign-in-at-another-address",
      caption: "The link leads to the configured address, where the same password signs in",
    },
  ],
} as const satisfies Journey;

export const emailCodeCloud = {
  id: "web-sign-in.email-code-cloud",
  feature: "sign-in.web-sign-in",
  surface: "cloud-web",
  title: "On Cloud, an emailed code signs a new person in",
  instance: "cloud",
  person: "none",
  proves: ["sign-in.web-sign-in/email-code-sign-in"],
  checkpoints: [
    {
      id: "code-sent",
      behavior: "sign-in.web-sign-in/email-code-sign-in",
      caption: "Entering an email asks for the code that was sent",
    },
    {
      id: "signed-in",
      behavior: "sign-in.web-sign-in/email-code-sign-in",
      caption: "The code signs in, and a new person is asked to create a team",
    },
  ],
} as const satisfies Journey;

const signOut = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `web-sign-in.sign-out-${instance}`,
    feature: "sign-in.web-sign-in",
    surface: instance === "cloud" ? "cloud-web" : "self-host-web",
    title: `Sign out on ${instance === "cloud" ? "Cloud" : "self-host"} ends the session`,
    instance,
    person: "signed-in",
    proves: ["sign-in.web-sign-in/sign-out"],
    checkpoints: [
      {
        id: "signed-out",
        behavior: "sign-in.web-sign-in/sign-out",
        caption: "Sign out returns to the sign-in page",
      },
      {
        id: "still-out",
        behavior: "sign-in.web-sign-in/sign-out",
        caption: "Opening the dashboard again shows the sign-in page",
      },
    ],
  }) as const satisfies Journey;

export const signOutSelfHost = signOut("self-host");

export const passkeyCloud = {
  id: "web-sign-in.passkey-cloud",
  feature: "sign-in.web-sign-in",
  surface: "cloud-web",
  title: "On Cloud, a passkey saved on the device signs in without an email code",
  instance: "cloud",
  person: "signed-in",
  proves: ["sign-in.web-sign-in/passkey-sign-in"],
  checkpoints: [
    {
      id: "signed-in",
      behavior: "sign-in.web-sign-in/passkey-sign-in",
      caption:
        "Sign in with a passkey opens the dashboard page it was asked for, without an email code",
    },
  ],
} as const satisfies Journey;

export const socialCloud = {
  id: "web-sign-in.social-cloud",
  feature: "sign-in.web-sign-in",
  surface: "cloud-web",
  title: "On Cloud, Continue with Google signs a new person in through Google",
  instance: "cloud",
  person: "none",
  proves: ["sign-in.web-sign-in/social-sign-in"],
  checkpoints: [
    {
      id: "signed-in",
      behavior: "sign-in.web-sign-in/social-sign-in",
      caption: "Coming back from Google signed in offers creating the first organization",
    },
  ],
} as const satisfies Journey;

export const cancelledCloud = {
  id: "web-sign-in.cancelled-cloud",
  feature: "sign-in.web-sign-in",
  surface: "cloud-web",
  title:
    "On Cloud, denying the sign-in at Google returns to the sign-in page saying it was canceled",
  instance: "cloud",
  person: "none",
  proves: ["sign-in.web-sign-in/cancelled-sign-in"],
  checkpoints: [
    {
      id: "cancelled",
      behavior: "sign-in.web-sign-in/cancelled-sign-in",
      caption: "Denying at Google comes back to the sign-in page saying sign-in was canceled",
    },
    {
      id: "still-out",
      behavior: "sign-in.web-sign-in/cancelled-sign-in",
      caption: "Opening the dashboard afterwards returns to the sign-in page",
    },
  ],
} as const satisfies Journey;

const switchAccount = onBoth({
  prefix: "web-sign-in",
  name: "switch",
  feature: "sign-in.web-sign-in",
  title: (product) => `On ${product}, switch between two members of one team and sign just one out`,
  selfHostBuildsApps: true,
  proves: ["sign-in.web-sign-in/switch-account"],
  checkpoints: [
    {
      id: "switched",
      behavior: "sign-in.web-sign-in/switch-account",
      caption: "The original account is active and the second sign-in remains available",
    },
    {
      id: "remaining",
      behavior: "sign-in.web-sign-in/switch-account",
      caption: "The second member can return without signing in again",
    },
  ],
});

export const switchSelfHost = switchAccount.selfHost;
export const switchCloud = switchAccount.cloud;
