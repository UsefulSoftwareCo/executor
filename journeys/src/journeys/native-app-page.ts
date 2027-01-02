import type { BehaviorId, Journey, JourneyCheckpoint } from "../contracts/journey.ts";

const onHosted = <
  const P extends readonly [BehaviorId, ...BehaviorId[]],
  const C extends ReadonlyArray<JourneyCheckpoint>,
>(spec: {
  readonly name: string;
  readonly title: (product: string) => string;
  readonly proves: P;
  readonly checkpoints: C;
}) => {
  const cloud = {
    id: `native-app-page.${spec.name}-cloud`,
    feature: "apps.app-ui",
    surface: "cloud-api",
    title: spec.title("Cloud"),
    instance: "cloud",
    person: "signed-in",
    browser: "cloud-web",
    client: "oauth",
    proves: spec.proves,
    checkpoints: spec.checkpoints,
  } as const satisfies Journey;
  const selfHost = {
    id: `native-app-page.${spec.name}-self-host`,
    feature: "apps.app-ui",
    surface: "self-host-api",
    title: spec.title("self-host"),
    instance: "self-host",
    person: "signed-in",
    browser: "self-host-web",
    client: "oauth",
    npmRegistry: "stand-in",
    proves: spec.proves,
    checkpoints: spec.checkpoints,
  } as const satisfies Journey;
  return { cloud, selfHost, declared: [cloud, selfHost] as ReadonlyArray<Journey> } as const;
};

export const open = onHosted({
  name: "open",
  title: (product) =>
    `On ${product}, a native client approves an app page's sign-in with its OAuth token, the web view that asked opens the bookmarked page, and another web view cannot use the answer`,
  proves: ["apps.app-ui/native-open"],
  checkpoints: [
    {
      id: "signed-in",
      behavior: "apps.app-ui/native-open",
      caption: "The phone's web view shows the bookmarked app page, signed in",
    },
  ],
});

export const refused = onHosted({
  name: "refused",
  title: (product) =>
    `On ${product}, approving an app sign-in with a dashboard session, an API key, a used request or a narrowed grant is refused, and narrowing the grant ends the app session`,
  proves: ["apps.app-ui/native-refused"],
  checkpoints: [],
});

export const explained = onHosted({
  name: "explained",
  title: (product) =>
    `On ${product}, a refused app sign-in says why: no access to an unshared or removed app, a limited connection, or an API key, and a shared app opens`,
  proves: ["apps.app-ui/native-refusal-explained"],
  checkpoints: [],
});

const otherOrganizationDeclared = onHosted({
  name: "other-team",
  title: (product) =>
    `On ${product}, a token of another organization cannot approve an app sign-in, and is answered the same once the app is gone`,
  proves: ["apps.app-ui/native-refusal-explained"],
  checkpoints: [],
});
export const otherOrganization = otherOrganizationDeclared.cloud;

export const signOut = onHosted({
  name: "sign-out",
  title: (product) =>
    `On ${product}, a native client that revokes its own grant ends its app session and can no longer approve an app sign-in`,
  proves: ["apps.app-ui/native-sign-out"],
  checkpoints: [],
});

export const nativeAppPageJourneys: ReadonlyArray<Journey> = [
  ...open.declared,
  ...refused.declared,
  ...explained.declared,
  otherOrganization,
  ...signOut.declared,
];
