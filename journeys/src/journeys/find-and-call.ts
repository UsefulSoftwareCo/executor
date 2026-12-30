import type { Journey } from "../contracts/journey.ts";

export const searchMcp = {
  id: "find-and-call.search-mcp",
  feature: "tools.find-and-call",
  surface: "mcp",
  title: "An agent finds an app's tools by words, a page at a time",
  instance: "local",
  proves: ["tools.find-and-call/search-by-words", "tools.find-and-call/search-pages"],
  checkpoints: [],
} as const satisfies Journey;

export const searchCli = {
  id: "find-and-call.search-cli",
  feature: "tools.find-and-call",
  surface: "cli",
  title: "executor search finds an app's tools by words, a page at a time",
  instance: "local",
  proves: ["tools.find-and-call/search-by-words", "tools.find-and-call/search-pages"],
  checkpoints: [],
} as const satisfies Journey;

export const describeMcp = {
  id: "find-and-call.describe-mcp",
  feature: "tools.find-and-call",
  surface: "mcp",
  title: "An agent reads a tool's signature, and an unknown path is reported missing",
  instance: "local",
  proves: ["tools.find-and-call/describe", "tools.find-and-call/describe-unknown-path"],
  checkpoints: [],
} as const satisfies Journey;

export const describeCli = {
  id: "find-and-call.describe-cli",
  feature: "tools.find-and-call",
  surface: "cli",
  title: "executor describe prints a tool's signature and reports an unknown path missing",
  instance: "local",
  proves: ["tools.find-and-call/describe", "tools.find-and-call/describe-unknown-path"],
  checkpoints: [],
} as const satisfies Journey;

export const approvalMcp = {
  id: "find-and-call.approval-mcp",
  feature: "tools.find-and-call",
  surface: "mcp",
  title: "A call that needs approval returns approval-required instead of running",
  instance: "local",
  proves: ["tools.find-and-call/call-needs-approval"],
  checkpoints: [],
} as const satisfies Journey;

export const approvalCli = {
  id: "find-and-call.approval-cli",
  feature: "tools.find-and-call",
  surface: "cli",
  title: "executor call on a tool that needs approval prints approval-required instead of running",
  instance: "local",
  proves: ["tools.find-and-call/call-needs-approval"],
  checkpoints: [],
} as const satisfies Journey;

export const unavailableMcp = {
  id: "find-and-call.unavailable-mcp",
  feature: "tools.find-and-call",
  surface: "mcp",
  title: "search reports an app that cannot list its tools",
  instance: "local",
  proves: ["tools.find-and-call/unavailable-app"],
  checkpoints: [],
} as const satisfies Journey;

export const callMcp = {
  id: "find-and-call.call-mcp",
  feature: "tools.find-and-call",
  surface: "mcp",
  title: "An agent calls several tools at once and gets each result in order",
  instance: "local",
  proves: ["tools.find-and-call/call"],
  checkpoints: [],
} as const satisfies Journey;

export const callCli = {
  id: "find-and-call.call-cli",
  feature: "tools.find-and-call",
  surface: "cli",
  title: "executor call runs one tool, or several at once, and prints each result in order",
  instance: "local",
  proves: ["tools.find-and-call/call"],
  checkpoints: [],
} as const satisfies Journey;
