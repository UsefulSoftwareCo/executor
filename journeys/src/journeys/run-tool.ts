import type { Journey } from "../contracts/journey.ts";

export const form = {
  id: "run-tool.form",
  feature: "tools.run-tool",
  surface: "local-web",
  title: "Run a tool from its input form, then from JSON",
  instance: "local",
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
} as const satisfies Journey;

export const invalidJson = {
  id: "run-tool.invalid-json",
  feature: "tools.run-tool",
  surface: "local-web",
  title: "Input that is not JSON is refused and nothing runs",
  instance: "local",
  proves: ["tools.run-tool/invalid-json-refused"],
  checkpoints: [
    {
      id: "refused",
      behavior: "tools.run-tool/invalid-json-refused",
      caption: "Input that is not JSON says Enter valid JSON",
    },
  ],
} as const satisfies Journey;

export const approval = {
  id: "run-tool.approval",
  feature: "tools.run-tool",
  surface: "local-web",
  title: "A tool that needs approval asks before it runs",
  instance: "local",
  proves: ["tools.run-tool/approval-in-dashboard"],
  checkpoints: [
    {
      id: "declined",
      behavior: "tools.run-tool/approval-in-dashboard",
      caption: "Asked for approval, declining does not run the tool",
    },
    {
      id: "approved",
      behavior: "tools.run-tool/approval-in-dashboard",
      caption: "Approving runs the tool",
    },
  ],
} as const satisfies Journey;

export const fails = {
  id: "run-tool.fails",
  feature: "tools.run-tool",
  surface: "local-web",
  title: "A tool that fails shows its error instead of a result",
  instance: "local",
  proves: ["tools.run-tool/tool-fails"],
  checkpoints: [
    {
      id: "failed",
      behavior: "tools.run-tool/tool-fails",
      caption: "The tool's error is shown instead of a result",
    },
  ],
} as const satisfies Journey;

export const returnedTab = {
  id: "run-tool.returned-tab",
  feature: "tools.run-tool",
  surface: "local-web",
  title: "A tab that comes back runs a tool once it knows its accounts, with the input kept",
  instance: "local",
  proves: ["tools.run-tool/returned-tab"],
  checkpoints: [
    {
      id: "left",
      behavior: "tools.run-tool/returned-tab",
      caption: "Input typed into a tab before it goes to the background",
    },
    {
      id: "ready",
      behavior: "tools.run-tool/returned-tab",
      caption: "The tab names the accounts as they are now and can run with the input typed before",
    },
  ],
} as const satisfies Journey;
