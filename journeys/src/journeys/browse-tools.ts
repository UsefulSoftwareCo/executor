import type { Journey } from "../contracts/journey.ts";

export const list = {
  id: "browse-tools.list",
  feature: "tools.browse-tools",
  surface: "local-web",
  title: "An app's Tools tab lists its tools and shows one tool's inputs",
  instance: "local",
  proves: ["tools.browse-tools/list-tools", "tools.browse-tools/inspect-tool"],
  checkpoints: [
    {
      id: "listed",
      behavior: "tools.browse-tools/list-tools",
      caption: "Tools lists the app's tools and marks what each one does",
    },
    {
      id: "inspected",
      behavior: "tools.browse-tools/inspect-tool",
      caption: "Choosing a tool shows what it takes",
    },
  ],
} as const satisfies Journey;

export const none = {
  id: "browse-tools.none",
  feature: "tools.browse-tools",
  surface: "local-web",
  title: "An app that exposes no tools says so",
  instance: "local",
  proves: ["tools.browse-tools/no-tools"],
  checkpoints: [
    {
      id: "no-tools",
      behavior: "tools.browse-tools/no-tools",
      caption: "The Tools tab of an app with no tools says so",
    },
  ],
} as const satisfies Journey;

export const reconnect = {
  id: "browse-tools.reconnect",
  feature: "tools.browse-tools",
  surface: "local-web",
  title:
    "When the linked account no longer signs in, Tools offers Reconnect, and reconnecting lists the tools again",
  instance: "local",
  provider: "github",
  providerTokens: "issued-only",
  proves: ["tools.browse-tools/account-needs-reconnect"],
  checkpoints: [
    {
      id: "needs-reconnect",
      behavior: "tools.browse-tools/account-needs-reconnect",
      caption:
        "Tools says the account's credentials are refused and offers Reconnect instead of the app's tools",
    },
    {
      id: "reconnected",
      behavior: "tools.browse-tools/account-needs-reconnect",
      caption: "After reconnecting at the service, Tools lists the app's tools again",
    },
  ],
} as const satisfies Journey;

export const perAccount = {
  id: "browse-tools.per-account",
  feature: "tools.browse-tools",
  surface: "local-web",
  title:
    "An app that lists tools for each linked account shows the tools of the linked account, and adds another account's tools when it is linked too",
  instance: "local",
  proves: ["tools.browse-tools/tools-per-account"],
  checkpoints: [
    {
      id: "herbs",
      behavior: "tools.browse-tools/tools-per-account",
      caption: "With the herb plot linked, Tools lists only its tool",
    },
    {
      id: "both",
      behavior: "tools.browse-tools/tools-per-account",
      caption: "With the vegetable plot linked as well, Tools lists both plots' tools",
    },
  ],
} as const satisfies Journey;
