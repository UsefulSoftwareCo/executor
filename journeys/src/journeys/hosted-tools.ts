import { onBoth } from "./hosted-pair.ts";

const prefix = "hosted-tools";

export const list = onBoth({
  prefix,
  name: "list",
  selfHostBuildsApps: true,
  feature: "tools.browse-tools",
  title: (product) => `An app's Tools tab on ${product} lists its tools and shows one's inputs`,
  proves: ["tools.browse-tools/list-tools", "tools.browse-tools/inspect-tool"],
  checkpoints: [
    {
      id: "listed",
      behavior: "tools.browse-tools/list-tools",
      caption: "Tools lists every tool, each marked with what it does to data",
    },
    {
      id: "inspected",
      behavior: "tools.browse-tools/inspect-tool",
      caption: "Choosing a tool shows its inputs",
    },
  ],
});

export const none = onBoth({
  prefix,
  name: "none",
  selfHostBuildsApps: true,
  feature: "tools.browse-tools",
  title: (product) => `An app with no tools says so on ${product}`,
  proves: ["tools.browse-tools/no-tools"],
  checkpoints: [
    {
      id: "no-tools",
      behavior: "tools.browse-tools/no-tools",
      caption: "The Tools tab says the app exposes no tools",
    },
  ],
});

export const form = onBoth({
  prefix,
  name: "form",
  selfHostBuildsApps: true,
  feature: "tools.run-tool",
  title: (product) => `Run a tool on ${product} from its input form, then from JSON`,
  proves: ["tools.run-tool/run-with-form", "tools.run-tool/json-input"],
  checkpoints: [
    {
      id: "form-result",
      behavior: "tools.run-tool/run-with-form",
      caption: "Running from the form shows the result",
    },
    {
      id: "json-result",
      behavior: "tools.run-tool/json-input",
      caption: "Running from JSON input shows the same kind of result",
    },
  ],
});

export const invalidJson = onBoth({
  prefix,
  name: "bad-json",
  selfHostBuildsApps: true,
  feature: "tools.run-tool",
  title: (product) => `Tool input that is not JSON is refused on ${product} and nothing runs`,
  proves: ["tools.run-tool/invalid-json-refused"],
  checkpoints: [
    {
      id: "refused",
      behavior: "tools.run-tool/invalid-json-refused",
      caption: "Input that is not JSON says Enter valid JSON",
    },
  ],
});

export const approval = onBoth({
  prefix,
  name: "approval",
  selfHostBuildsApps: true,
  feature: "tools.run-tool",
  title: (product) => `A tool that needs approval asks in the ${product} dashboard before it runs`,
  proves: ["tools.run-tool/approval-in-dashboard"],
  checkpoints: [
    {
      id: "declined",
      behavior: "tools.run-tool/approval-in-dashboard",
      caption: "After declining, the notebook still has no notes",
    },
    {
      id: "approved",
      behavior: "tools.run-tool/approval-in-dashboard",
      caption: "Approving runs the tool",
    },
  ],
});

export const fails = onBoth({
  prefix,
  name: "fails",
  selfHostBuildsApps: true,
  feature: "tools.run-tool",
  title: (product) => `A tool that fails on ${product} shows its error instead of a result`,
  proves: ["tools.run-tool/tool-fails"],
  checkpoints: [
    {
      id: "failed",
      behavior: "tools.run-tool/tool-fails",
      caption: "The tool's error is shown instead of a result",
    },
  ],
});

export const perAccount = onBoth({
  prefix,
  name: "per-account",
  selfHostBuildsApps: true,
  feature: "tools.browse-tools",
  title: (product) =>
    `On ${product}, an app that lists tools for each linked account shows the tools of the linked account, and adds another account's tools when it is linked too`,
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
});
