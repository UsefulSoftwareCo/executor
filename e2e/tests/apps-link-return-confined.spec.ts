import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { Api } from "../support/api.ts";
import { newFormatPing, todaysFormatPing } from "../support/call-time-apps.ts";
import { HostedLive, TestLive, withCase, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const signedOut = (origin: string, host: string, path: string) =>
  Effect.callback<{
    readonly status: number;
    readonly location: string | null;
    readonly text: string;
  }>((resume) => {
    const server = new URL(origin);
    let text = "";
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "GET",
        headers: {
          host,
          accept: "text/html",
          referer: `http://${host}/`,
          "sec-fetch-site": "same-origin",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
        });
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              location: response.headers.location ?? null,
              text,
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.die(error)));
    sent.end();
  });

const linkPage = "/_executor/accounts/link?name=key&return=%2Fdone";
const otherHostPage = "/_executor/not-a-page?name=key&return=%2Fdone";

const pinConfined = (
  answers: {
    readonly todayLink: { readonly status: number; readonly text: string };
    readonly todayOther: { readonly status: number; readonly text: string };
    readonly newFormatLink: { readonly status: number; readonly location: string | null };
  },
  signIn: RegExp,
) => {
  expect(
    [answers.todayLink.status, answers.todayLink.text],
    "a today's app's account-link path answers a signed-out request as every other host-owned path does, as before the app platform",
  ).toEqual([answers.todayOther.status, answers.todayOther.text]);
  expect(
    answers.newFormatLink.status,
    "a new-format app's account-link page sends a signed-out member to sign in",
  ).toBeGreaterThanOrEqual(300);
  expect(answers.newFormatLink.status).toBeLessThan(400);
  expect(answers.newFormatLink.location ?? "").toMatch(signIn);
};

layer(TestLive, { excludeTestServices: true })("The account-link return on local", (it) => {
  it.effect(scenarios.localAppsLinkReturnConfined.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const suffix = randomUUID().slice(0, 8);
        const deployed = (name: string, files: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            const answer = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(answer.status, JSON.stringify(answer.body)).toBe(200);
            const id = (answer.body as { app: { id: string } }).app.id;
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${id}?owner=local`, undefined, headers)
                .pipe(Effect.ignore),
            );
            return id;
          });
        const today = yield* deployed(`Link return today ${suffix}`, todaysFormatPing("today"));
        const newFormat = yield* deployed(`Link return new ${suffix}`, newFormatPing("v0"));
        const port = new URL(target.metadata.origin).port;
        const hostOf = (id: string) => `${id.replace(/^app_/u, "app-")}.localhost:${port}`;
        const answers = {
          todayLink: yield* signedOut(target.metadata.origin, hostOf(today), linkPage),
          todayOther: yield* signedOut(target.metadata.origin, hostOf(today), otherHostPage),
          newFormatLink: yield* signedOut(target.metadata.origin, hostOf(newFormat), linkPage),
        };
        yield* evidence.json("link-return.json", answers);
        pinConfined(answers, /\/_executor\/auth\/|\/app-auth/u);
      }),
    ),
  );
});

layer(HostedLive, { excludeTestServices: true })("The account-link return on self-host", (it) => {
  it.effect(scenarios.selfHostAppsLinkReturnConfined.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const suffix = randomUUID().slice(0, 8);
        const today = yield* deploy(
          actors.owner,
          `Link return today ${suffix}`,
          todaysFormatPing("today"),
        );
        const newFormat = yield* deploy(
          actors.owner,
          `Link return new ${suffix}`,
          newFormatPing("v0"),
        );
        yield* setAudience(newFormat.id, { kind: "everyone" });
        const port = new URL(target.metadata.origin).port;
        const hostOf = (slug: string) => `${slug}.${actors.organization.slug}.localhost:${port}`;
        const answers = {
          todayLink: yield* signedOut(target.metadata.origin, hostOf(today.slug), linkPage),
          todayOther: yield* signedOut(target.metadata.origin, hostOf(today.slug), otherHostPage),
          newFormatLink: yield* signedOut(target.metadata.origin, hostOf(newFormat.slug), linkPage),
        };
        yield* evidence.json("link-return.json", answers);
        pinConfined(answers, /\/app-auth|\/_executor\/auth\//u);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
