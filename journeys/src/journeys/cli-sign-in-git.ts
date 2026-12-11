import type { Journey } from "../contracts/journey.ts";

const products = { "self-host": "self-host", cloud: "Cloud" } as const;
const surfaces = { "self-host": "self-host-web", cloud: "cloud-web" } as const;

const clone = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    id: `cli-sign-in.clone-${instance}`,
    feature: "apps.source",
    surface: surfaces[instance],
    instance,
    person: "signed-in",
    ...(instance === "self-host" ? { npmRegistry: "stand-in" as const } : {}),
    title: `With executor apps credential as its helper, git clones an app on ${products[instance]}, pulls a commit saved in Executor and pushes one that History lists and that is not deployed`,
    proves: ["apps.source/clone-with-git", "apps.source/push-does-not-deploy"],
    checkpoints: [
      {
        id: "pushed",
        behavior: "apps.source/clone-with-git",
        caption: "History lists the commit pulled from Executor and the one pushed over Git",
      },
      {
        id: "not-deployed",
        behavior: "apps.source/push-does-not-deploy",
        caption:
          "Source says both newer commits are not deployed and the first commit is still live",
      },
    ],
  }) as const satisfies Journey;

export const cloneSelfHost = clone("self-host");
export const cloneCloud = clone("cloud");
