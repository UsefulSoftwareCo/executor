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

export const appsLoginInvalidHost = {
  id: "cli-sign-in.apps-login-bad-host",
  feature: "sign-in.cli-sign-in",
  surface: "cli",
  title:
    "executor apps login with a host that is not an Executor origin is refused before any link",
  instance: "local",
  proves: ["sign-in.cli-sign-in/apps-login-invalid-host"],
  checkpoints: [],
} as const satisfies Journey;

const appsLogin = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.apps-login-${instance}`,
    feature: "sign-in.cli-sign-in",
    surface: "cli",
    title: `executor apps login against ${products[instance]} signs in exactly as executor login does, and app commands work after either`,
    instance,
    proves: ["sign-in.cli-sign-in/apps-login-alias"],
    checkpoints: [],
  }) as const satisfies Journey;

export const appsLoginSelfHost = appsLogin("self-host");
export const appsLoginCloud = appsLogin("cloud");

const archived = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.archived-${instance}`,
    feature: "sign-in.cli-sign-in",
    surface: "cli",
    browser: web[instance],
    title: `executor login against ${products[instance]} with every organization archived is offered no organization to connect to`,
    instance,
    person: "signed-in",
    proves: ["sign-in.cli-sign-in/device-skips-archived"],
    checkpoints: [
      {
        id: "none",
        behavior: "sign-in.cli-sign-in/device-skips-archived",
        caption: "The request says there are no active organizations and offers Deny, not Connect",
      },
    ],
  }) as const satisfies Journey;
export const archivedSelfHost = archived("self-host");
export const archivedCloud = archived("cloud");
