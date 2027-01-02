import { WorkflowFailure } from "apps/contracts";
import {
  AccountId,
  AppEvaluationFailed,
  AppId,
  AppProviderFailed,
  OAuthRenewalFailed,
  ToolCallFailed,
  ToolName,
  VersionId,
} from "@executor-js/sdk/core";
import type { NativePageMissing } from "@executor-js/mcp";
import { AppEgressFailed } from "../src/implementation/app-egress.ts";

const app = { app: AppId.make("app_desk"), version: VersionId.make("dpl_desk") };
const account = AccountId.make("acc_desk");
const call = { ...app, tool: ToolName.make("read"), reason: "It failed" };
const appError = { source: "app", errorName: "Error", message: "It failed" } as const;
const refused = { phase: "connect", reason: "request", status: 404 } as const;
const unanswered = { phase: "connect", reason: "request" } as const;
const unreadableSkill = {
  ...app,
  reason: "Skill evaluation failed",
  loading: "skills",
  skillFile: {
    file: "skills/desk/SKILL.md",
    reason: "frontmatter",
    fault: "it has no header between --- lines",
  },
} as const;

const protocolError = (data: unknown) =>
  Object.assign(new Error("It failed"), { _tag: "ProtocolError", code: -32603, data });
const appPage = (missing: NativePageMissing) => protocolError({ page: missing });

export const expected = {
  "a service refuses": () =>
    new AppProviderFailed({ ...app, reason: "unauthorized", status: 401, phase: "connect" }),
  "a service is down": () =>
    new AppProviderFailed({ ...app, reason: "unavailable", status: 503, phase: "connect" }),
  "a sign-in ended": () =>
    new OAuthRenewalFailed({
      account,
      reason: "renewal_rejected",
      cause: { stage: "refresh", status: 400 },
    }),
  "a service rejects the OAuth client": () =>
    new OAuthRenewalFailed({
      account,
      reason: "client_rejected",
      cause: { stage: "refresh", status: 401 },
    }),
  "a service refuses to renew a sign-in without saying why": () =>
    new OAuthRenewalFailed({
      account,
      reason: "incompatible_response",
      cause: { stage: "refresh", status: 404 },
    }),
  "an app's code throws while loading": () =>
    new AppEvaluationFailed({ ...app, reason: "It failed", failure: appError }),
  "an app's code throws in a tool": () => new ToolCallFailed({ ...call, failure: appError }),
  "an app's MCP server refuses": () =>
    new AppEvaluationFailed({ ...app, reason: "It failed", mcp: refused }),
  "an app's skill file cannot be read": () => new AppEvaluationFailed(unreadableSkill),
  "an app's workflow step throws": () =>
    new WorkflowFailure({ reason: "execution", retryable: false, errorName: "Error" }),
  "an app cannot give its page": () => appPage("app-error"),
  "an app's page cannot be read": () => appPage("unreadable"),
  "a page is not there": () => appPage("not-found"),
  "the caller left": () =>
    Object.assign(new Error("The client has disconnected"), { name: "AbortError" }),
};
export const ours = {
  "an app's data store fails": () =>
    new AppEvaluationFailed({
      ...app,
      reason: "It failed",
      failure: { ...appError, source: "storage" },
    }),
  "Executor's network refuses a request": () =>
    new ToolCallFailed({ ...call, failure: { ...appError, errorName: "NetworkRefused" } }),
  "Executor cannot use a sign-in answer": () =>
    new OAuthRenewalFailed({
      account,
      reason: "incompatible_response",
      cause: { stage: "refresh", status: 200 },
    }),
  "a workflow's cache fails": () =>
    new WorkflowFailure({ reason: "execution", retryable: true, errorName: "CacheError" }),
  "Executor's network refuses a workflow's request": () =>
    new WorkflowFailure({ reason: "execution", retryable: true, errorName: "NetworkRefused" }),
  "a workflow's database is full": () =>
    new WorkflowFailure({
      reason: "execution",
      retryable: false,
      errorName: "DatabaseLimitExceeded",
    }),
  "an error cannot be read": () =>
    Object.defineProperty(
      Object.assign(new Error("It failed"), { _tag: "AppProviderFailed" }),
      "status",
      {
        get: () => {
          throw new Error("unreadable");
        },
      },
    ),
  "an app's Worker fails": () =>
    new AppEvaluationFailed({
      ...app,
      reason: "It failed",
      runtime: { kind: "worker", failure: "memory" },
    }),
  "an app's skills do not load and no file is named": () =>
    new AppEvaluationFailed({ ...app, reason: "Skill evaluation failed", loading: "skills" }),
  "an app's Worker fails beside an unreadable skill file": () =>
    new AppEvaluationFailed({
      ...unreadableSkill,
      runtime: { kind: "worker", failure: "memory" },
    }),
  "an app's data store fails beside an unreadable skill file": () =>
    new AppEvaluationFailed({ ...unreadableSkill, failure: { ...appError, source: "storage" } }),
  "a call was not sent": () => new ToolCallFailed({ ...call, failure: appError, notSent: true }),
  "a call has no known cause": () => new ToolCallFailed(call),
  "a sign-in service was not reached": () =>
    new OAuthRenewalFailed({ account, reason: "service_unavailable" }),
  "an MCP server was not reached": () =>
    new AppEvaluationFailed({ ...app, reason: "It failed", mcp: unanswered }),
  "a service was not reached": () => new AppProviderFailed({ ...app, reason: "unavailable" }),
  "the workflow engine fails": () => new WorkflowFailure({ reason: "engine", retryable: true }),
  "the app network fails": () => new AppEgressFailed({ stage: "send", failure: "internal" }),
  "an app is not reached for its page": () => appPage("unreachable"),
  "an app takes too long over its page": () => appPage("timed-out"),
  "an MCP request fails": () => protocolError(undefined),
  "code throws": () => new TypeError("undefined is not a function"),
};
