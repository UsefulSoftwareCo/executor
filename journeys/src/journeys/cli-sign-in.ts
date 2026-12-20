import type { Journey } from "../contracts/journey.ts";

export const appsNoSignInHost = {
  id: "cli-sign-in.apps-no-sign-in-host",
  feature: "sign-in.cli-sign-in",
  surface: "cli",
  title: "An executor apps command on a host that offers no sign-in fails at once",
  instance: "local",
  proves: ["sign-in.cli-sign-in/apps-command-no-sign-in-host"],
  checkpoints: [],
} as const satisfies Journey;

export const whoami = {
  id: "cli-sign-in.whoami",
  feature: "sign-in.cli-sign-in",
  surface: "cli",
  title: "executor whoami prints the host the CLI uses and what it reaches, as JSON",
  instance: "local",
  proves: ["sign-in.cli-sign-in/whoami"],
  checkpoints: [],
} as const satisfies Journey;

const noSignIn = <I extends "self-host" | "cloud">(instance: I, name: string) =>
  ({
    id: `cli-sign-in.no-sign-in-${name}`,
    feature: "sign-in.cli-sign-in",
    surface: "cli",
    title: `An executor apps command on ${instance === "cloud" ? "Cloud" : "self-host"} with no sign-in fails at once and says to run executor login`,
    instance,
    proves: ["sign-in.cli-sign-in/apps-without-sign-in"],
    checkpoints: [],
  }) as const satisfies Journey;

export const noSignInSelfHost = noSignIn("self-host", "self-host");
export const noSignInCloud = noSignIn("cloud", "cloud");

const products = { "self-host": "self-host", cloud: "Cloud" } as const;
const web = { "self-host": "self-host-web", cloud: "cloud-web" } as const;

const approved = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.approved-${instance}`,
    feature: "sign-in.cli-sign-in",
    surface: "cli",
    browser: web[instance],
    title: `executor login against ${products[instance]}, approved in the browser with a chosen approval mode, signs app commands in`,
    instance,
    proves: [
      "sign-in.cli-sign-in/code-approved-in-browser",
      "sign-in.cli-sign-in/choose-apps-and-approvals",
      "sign-in.cli-sign-in/apps-use-login",
      "sign-in.cli-sign-in/whoami",
    ],
    checkpoints: [
      {
        id: "approval",
        behavior: "sign-in.cli-sign-in/code-approved-in-browser",
        caption: "The printed link opens the request with the device's code",
      },
      {
        id: "access",
        behavior: "sign-in.cli-sign-in/apps-use-login",
        caption: "All apps includes deploying apps",
      },
      {
        id: "approvals",
        behavior: "sign-in.cli-sign-in/choose-apps-and-approvals",
        caption: "The person chooses how approvals are answered",
      },
      {
        id: "connected",
        behavior: "sign-in.cli-sign-in/code-approved-in-browser",
        caption: "After Connect the device is connected",
      },
    ],
  }) as const satisfies Journey;

export const approvedSelfHost = approved("self-host");
export const approvedCloud = approved("cloud");

const denied = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.denied-${instance}`,
    feature: "sign-in.cli-sign-in",
    surface: "cli",
    browser: web[instance],
    title: `Denying executor login against ${products[instance]} leaves the CLI signed out`,
    instance,
    proves: ["sign-in.cli-sign-in/denied-code"],
    checkpoints: [
      {
        id: "denied",
        behavior: "sign-in.cli-sign-in/denied-code",
        caption: "After Deny the page says the request was denied",
      },
    ],
  }) as const satisfies Journey;

export const deniedSelfHost = denied("self-host");
export const deniedCloud = denied("cloud");

const logout = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.logout-${instance}`,
    feature: "sign-in.cli-sign-in",
    surface: "cli",
    browser: web[instance],
    title: `executor logout removes the CLI's sign-in for ${products[instance]}`,
    instance,
    proves: ["sign-in.cli-sign-in/logout"],
    checkpoints: [],
  }) as const satisfies Journey;

export const logoutSelfHost = logout("self-host");
export const logoutCloud = logout("cloud");

const wrongCode = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.wrong-code-${instance}`,
    feature: "sign-in.cli-sign-in",
    surface: web[instance],
    title: `A code that matches no waiting request cannot be checked on ${products[instance]}`,
    instance,
    proves: ["sign-in.cli-sign-in/wrong-code"],
    checkpoints: [
      {
        id: "refused",
        behavior: "sign-in.cli-sign-in/wrong-code",
        caption: "A code nobody is waiting on is refused, and the page asks to try again",
      },
    ],
  }) as const satisfies Journey;

export const wrongCodeSelfHost = wrongCode("self-host");
export const wrongCodeCloud = wrongCode("cloud");
