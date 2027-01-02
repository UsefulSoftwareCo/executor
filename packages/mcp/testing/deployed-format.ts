import {
  SuppliedDeployAnswered,
  type AppId,
  type AppSlug,
  type ApprovalRequestId,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import {
  executionProgress,
  reportedCalls,
  type ExecutionProgress,
} from "../src/implementation/execute.ts";
import { approvalFor } from "./approved-result.ts";
import { notesSession, version } from "./notes-session.ts";

const Answer = Schema.Struct({
  result: Schema.Struct({
    structuredContent: Schema.Struct({
      execution: Schema.Struct({
        toolCalls: Schema.Array(
          Schema.Struct({
            outcome: Schema.String,
            deployedFormat: Schema.optionalKey(Schema.String),
          }),
        ),
      }),
    }),
  }),
});

const supplied = "app_supplied" as AppId;
const apps = ["manager", "executor"].map((slug) => ({
  id: slug === "manager" ? supplied : ("app_notes" as AppId),
  slug: slug as AppSlug,
  name: slug,
  activeVersion: version,
}));

type Deploy = {
  readonly app: "manager" | "executor";
  readonly tool: "apps.deploy" | "appManagement.deploy";
  readonly format: "v1" | "v2";
  readonly toolError: boolean;
};

const answered = ({ app, format, tool, toolError }: Deploy) =>
  Effect.gen(function* () {
    const value =
      tool === "apps.deploy" ? { format: { name: format } } : { app: { format: { name: format } } };
    if (app === "manager" && !toolError) (yield* SuppliedDeployAnswered)?.(value);
    return {
      status: "completed" as const,
      value,
      ...(toolError ? { toolError: true as const } : {}),
    };
  });

export const deploysInOneAnswer = (
  deploys: ReadonlyArray<Deploy>,
  via: "execute" | "call",
  approval: "none" | "automatic" | "resume",
  hinted: boolean,
) =>
  Effect.gen(function* () {
    const asked = (input: unknown) => (input as { readonly deploy: number }).deploy;
    const named = (input: unknown) => deploys[asked(input)]!;
    const { call } = yield* notesSession(
      {
        listApps: () => Effect.succeed(apps),
        hintAppBySlug: (slug) =>
          Effect.succeed(hinted ? apps.find((app) => app.slug === slug) : undefined),
        acceptsUnlistedTools: () => Effect.succeed(true),
        callTool: ({ app, tool, input }) =>
          Effect.gen(function* () {
            yield* Effect.yieldNow;
            if (approval === "none") return yield* answered(named(input));
            const requestId = `apr_${asked(input)}` as ApprovalRequestId;
            const pending = approvalFor(app, input);
            return { ...pending, requestId, invocation: { ...pending.invocation, tool } };
          }),
        resumeInvocation: ({ invocation }) => answered(named(invocation.input)),
      },
      approval === "resume" ? "model" : "automatic",
    );
    const requests = deploys.map(({ app, tool }, deploy) => ({
      path: `tools.${app}.${tool}`,
      input: { deploy },
    }));
    let text = yield* via === "call"
      ? call("call", { calls: requests })
      : call("execute", {
          code: `await Promise.all([${requests
            .map(({ path, input }) => `${path}(${JSON.stringify(input)})`)
            .join(", ")}]);`,
        });
    for (const _ of approval === "resume" ? deploys : []) {
      const requestId = /"requestId":\s*"([^"]+)"/.exec(text)?.[1];
      text = yield* call("resume", { requestId, response: { action: "accept" } });
    }
    const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    const { result } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Answer))(json);
    return result.structuredContent.execution.toolCalls;
  }).pipe(Effect.scoped);

export const reportedDeploy = (outcome: ExecutionProgress["calls"][number]["outcome"]) => {
  const progress = executionProgress(undefined);
  progress.calls.push({ name: "executor.apps.deploy", outcome, deployedFormat: "v1" });
  return reportedCalls(progress)[0];
};
