import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { restAnswersBeforeTheMove, newFormatRestApp } from "../support/new-format-rest-app.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const volatile = /^(reference|requestId|expiresAt|createdAt|updatedAt|traceId)$/u;
const masked = (value: unknown, ids: Readonly<Record<string, string>>): unknown => {
  if (typeof value === "string")
    return Object.entries(ids)
      .reduce((text, [name, id]) => text.replaceAll(id, `<${name}>`), value)
      .replaceAll(/dpl_[0-9a-f-]{36}/gu, "<deployment>")
      .replaceAll(/ver_[0-9a-f-]{36}/gu, "<version>");
  if (Array.isArray(value)) return value.map((item) => masked(item, ids));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        volatile.test(key) ? typeof inner : masked(inner, ids),
      ]),
    );
  return value;
};

const restAnswers = Effect.gen(function* () {
  const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
  const suffix = randomUUID().slice(0, 8);
  const app = yield* deploy(actors.owner, `Rest routes ${suffix}`, newFormatRestApp("v0"));
  const saved = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
    name: `Rest saved ${suffix}`,
    files: newFormatRestApp("saved"),
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const savedApp = saved.body as { readonly id: string; readonly slug: string };
  const ids = {
    app: app.id,
    slug: app.slug,
    saved: savedApp.id,
    savedSlug: savedApp.slug,
    organization: actors.organization.id,
    suffix,
  };
  const answer = (
    actor: typeof actors.owner,
    method: "GET" | "POST",
    path: string,
    payload?: unknown,
  ) =>
    Effect.map(api.request(actor, method, `${prefix}${path}`, payload), (response) => ({
      status: response.status,
      body: masked(response.body, ids),
    }));
  const call = (actor: typeof actors.owner, id: string, tool: string, input: unknown) =>
    answer(actor, "POST", `/apps/${id}/tools/call`, { tool, input });
  yield* setAudience(app.id, { kind: "everyone" });
  const owner = {
    call: yield* call(actors.owner, app.id, "ping", {}),
    needsApproval: yield* call(actors.owner, app.id, "change", { to: "x" }),
    notDeployed: yield* call(actors.owner, savedApp.id, "ping", {}),
    skills: yield* answer(actors.owner, "GET", `/apps/${app.id}/skills`),
    skill: yield* answer(actors.owner, "GET", `/apps/${app.id}/skills/items`),
    notDeployedSkills: yield* answer(actors.owner, "GET", `/apps/${savedApp.id}/skills`),
  };
  yield* setAudience(app.id, { kind: "private" });
  const refused = {
    call: yield* call(actors.member, app.id, "ping", {}),
    skills: yield* answer(actors.member, "GET", `/apps/${app.id}/skills`),
    skill: yield* answer(actors.member, "GET", `/apps/${app.id}/skills/items`),
  };
  const today = yield* deploy(actors.owner, `Rest today ${suffix}`, todaysFormatPing("today"));
  const asToday = (value: unknown, appId: string, slug: string) =>
    JSON.parse(
      JSON.stringify(masked(value, { ...ids, app: appId, slug }))
        .replaceAll(`<${appId}>`, "<app>")
        .replaceAll("<deployment>", "<version>"),
    ) as unknown;
  const unknown = {
    tool: asToday(yield* call(actors.owner, app.id, "nope", {}), app.id, app.slug),
    skill: asToday(
      yield* answer(actors.owner, "GET", `/apps/${app.id}/skills/nope`),
      app.id,
      app.slug,
    ),
  };
  const todays = {
    tool: asToday(yield* call(actors.owner, today.id, "nope", {}), today.id, today.slug),
    skill: asToday(
      yield* answer(actors.owner, "GET", `/apps/${today.id}/skills/nope`),
      today.id,
      today.slug,
    ),
  };
  return { owner, refused, unknown, todays };
});

const pinRest = (answers: Effect.Success<typeof restAnswers>) => {
  expect(
    { owner: answers.owner, refused: answers.refused },
    "every answer is the one recorded before the type took the view's crossings",
  ).toEqual(restAnswersBeforeTheMove);
  const refusedBeforeTheApp = (answer: unknown) => {
    const { body, ...rest } = answer as { readonly body: Record<string, unknown> };
    const { mayHaveWritten: _written, message: _message, ...fields } = body;
    return { ...rest, body: fields };
  };
  expect(
    answers.unknown.skill,
    "an unknown skill answers exactly as it does for a today's app on the same route",
  ).toEqual(answers.todays.skill);
  expect(
    refusedBeforeTheApp(answers.unknown.tool),
    "an unknown tool answers as it does for a today's app on the same route, but for mayHaveWritten",
  ).toEqual(refusedBeforeTheApp(answers.todays.tool));
  expect(
    (answers.unknown.tool as { readonly body: Record<string, unknown> }).body.mayHaveWritten,
    "the host refuses a new-format app's unknown tool before the app runs, so nothing may have been written; today's runtime enters the app first",
  ).toBeUndefined();
};

layer(HostedLive, { excludeTestServices: true })("A new-format app's REST routes", (it) => {
  it.effect(
    scenarios.selfHostAppsNewFormatRest.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const answers = yield* restAnswers;
          yield* (yield* Evidence).json("new-format-rest.json", answers);
          pinRest(answers);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    180_000,
  );

  it.effect(
    scenarios.cloudAppsNewFormatRest.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const answers = yield* restAnswers;
          yield* (yield* Evidence).json("new-format-rest.json", answers);
          pinRest(answers);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    240_000,
  );
});
