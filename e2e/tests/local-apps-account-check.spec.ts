import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import {
  AccountsPage,
  CheckAnswer,
  accountCheckApp,
  revokedMessage,
  timedOutMessage,
} from "../support/account-check-app.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Target } from "../support/platform.ts";

const pages = "/dashboard/api/apps-host/apps";
const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Started = Schema.Struct({ id: Schema.String });
const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 12);

layer(TestLive, { excludeTestServices: true })("Local account checks", (it) => {
  it.effect(
    scenarios.localAppsAccountCheckFailures.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
            session.send(method, path, payload, headers);
          const deployed = yield* send("POST", "/v1/apps/deploy", {
            owner: "local",
            name: `Account check ${randomUUID().slice(0, 8)}`,
            files: accountCheckApp("account-check"),
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
          const linkKey = (requirement: string, value: string) =>
            Effect.gen(function* () {
              const started = yield* body(
                Started,
                yield* send("POST", "/v1/account-connections", {
                  owner: "local",
                  target: { app: app.id, requirement, scope: "user" },
                }),
              );
              const submitted = yield* send("POST", "/v1/account-connections/submit", {
                connection: started.id,
                owner: "local",
                method: "key",
                label: requirement,
                fields: { api_key: value },
              });
              expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
              return (yield* body(Started, submitted)).id;
            });
          const base = `${pages}/${app.id}`;

          const token = `revoked-${randomUUID()}`;
          const keyAccount = yield* linkKey("key", token);
          const checked = yield* send("POST", `${base}/accounts/key/check`, {
            account: keyAccount,
          });
          expect(checked.status, JSON.stringify(checked.body)).toBe(200);
          expect(
            {
              carries: JSON.stringify(checked.body).includes(token),
              fingerprint: fingerprint(token),
            },
            "the check's answer does not carry the token it was handed",
          ).toEqual({ carries: false, fingerprint: fingerprint(token) });
          expect(
            yield* body(CheckAnswer, checked),
            "a check that fails says its own kind and message, the token replaced",
          ).toEqual({ status: "failed", kind: "unauthorized", message: revokedMessage });

          const slowAccount = yield* linkKey("slow", `slow-${randomUUID()}`);
          const slow = yield* send("POST", `${base}/accounts/slow/check`, { account: slowAccount });
          expect(slow.status, JSON.stringify(slow.body)).toBe(200);
          expect(
            yield* body(CheckAnswer, slow),
            "a check that does not finish in time could not verify the account",
          ).toEqual({ status: "failed", kind: "unverified", message: timedOutMessage });

          const page = yield* send("GET", `${base}/accounts`);
          expect(
            JSON.stringify(page.body).includes(token),
            "the accounts page never shows the token",
          ).toBe(false);
          const read = yield* body(AccountsPage, page);
          const linkOf = (name: string) =>
            read.accounts.find((account) => account.name === name)?.links[0];
          expect(linkOf("key"), "an unauthorized check asks the person to reconnect").toMatchObject(
            {
              needsReconnection: true,
              check: { status: "failed", kind: "unauthorized", message: revokedMessage },
            },
          );
          expect(linkOf("slow"), "a check that timed out asks nobody to reconnect").toMatchObject({
            needsReconnection: false,
            check: { status: "failed", kind: "unverified", message: timedOutMessage },
          });
        }),
      ),
    180_000,
  );
});
