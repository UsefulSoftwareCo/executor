import { expect, layer } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { newFormatPing } from "../support/call-time-apps.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { McpOAuth } from "../support/mcp-oauth.ts";
import { reveal } from "../support/failure-text.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { serverControl } from "../support/server-control.ts";
import { measured, measuredTool, send, type Connection } from "../support/statements.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });

const Pending = Schema.Struct({
  status: Schema.Literals(["approval-required", "input-required"]),
  requestId: Schema.String,
});

const answer = (measure: { readonly result: unknown }, name: string) =>
  JSON.parse(JSON.stringify(measure.result).replaceAll(name, "<app>")) as unknown;

layer(HostedLive, { excludeTestServices: true })("New-format tool call statements", (it) => {
  it.effect(
    scenarios.selfHostAppsToolCallStatements.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            evidence = yield* Evidence,
            mcp = yield* McpClient;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Statements ${randomUUID().slice(0, 8)}`,
            files: newFormatPing("v0"),
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const app = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );
          const created = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "New-format statements",
          });
          expect(created.status).toBe(200);
          const token = yield* body(Token, created);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: token.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(token.key, "pat", {
            organization: actors.organization.id,
            mode: "model",
          });

          const statements = (operation: string) =>
            measured(client, operation, `tools[${JSON.stringify(app.slug)}].ping`).pipe(
              Effect.tap((measure) =>
                Effect.sync(() => expect(JSON.stringify(measure.result)).toContain("pong v0")),
              ),
            );

          const first = yield* statements("The first call after deploy");
          const warm = yield* statements("A warm call");
          const again = yield* statements("Another warm call");
          for (let index = 0; index < 19; index++) {
            const other = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name: `Statements beside ${index} ${randomUUID().slice(0, 8)}`,
              files: newFormatPing(`v${index + 1}`),
            });
            expect(other.status, JSON.stringify(other.body)).toBe(200);
            const otherApp = yield* body(Deployed, other);
            yield* Effect.addFinalizer(() =>
              api
                .request(actors.owner, "DELETE", `${prefix}/apps/${otherApp.id}`)
                .pipe(Effect.ignore),
            );
          }
          yield* statements("A warm call with nineteen more new-format apps beside it");
          const crowded = yield* statements("Another call with twenty new-format apps");
          yield* evidence.json("new-format-statements.json", { first, warm, again, crowded });
          const texts = (measure: typeof warm) => measure.texts;
          expect(warm.count, "a warm new-format call makes six statements").toBe(6);
          const own = first.statements.filter((statement) => !statement.background);
          expect(
            own.length,
            "the first call after a deploy makes seven statements of its own, leaving out the app's tool listing it starts in the background",
          ).toBe(7);
          expect(
            first.readTwice.map((read) => read.text.slice(0, 40)),
            "the first call after a deploy reads the app's SDK deployment row twice, as nothing is read ahead yet",
          ).toEqual(['SELECT "deployment"."id" AS "deployment:']);
          expect(
            warm.statements.some((statement) => statement.text.startsWith("select d.app, d.id")),
            "the call takes the app's deployment its request's discovery already read",
          ).toBe(false);
          expect(texts(again), "another warm call makes the same statements").toEqual(texts(warm));
          expect(warm.readTwice, "no row is read twice in one call").toEqual([]);
          expect(
            warm.writes.map((write) => write.under),
            "it writes only the key's last use, when due, and the call's own record",
          ).toEqual(expect.arrayContaining(["product.tool_call_log.write"]));
          expect(
            warm.writes.filter(
              (write) =>
                write.under !== "product.tool_call_log.write" &&
                write.under !== "auth.authenticate",
            ),
            "no write besides the key's last use and the call's own record",
          ).toEqual([]);
          expect(
            texts(crowded),
            "with twenty new-format apps in the organization a call makes exactly the statements it makes with one",
          ).toEqual(texts(warm));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsToolCallRefusals.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, setAudience, cleanups } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            mcp = yield* McpClient,
            oauth = yield* McpOAuth,
            browser = yield* Browser;
          const suffix = randomUUID().slice(0, 8);
          const app = yield* deploy(actors.owner, `Refusals ${suffix}`, newFormatPing("v0"));
          const beside = yield* deploy(
            actors.owner,
            `Refusals beside ${suffix}`,
            newFormatPing("v1"),
          );
          const keys = new Map<string, typeof Token.Type.key>();
          const connect = (actor: Session, label: string, organization: string) =>
            Effect.gen(function* () {
              const created = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
                name: `New-format refusals ${label}`,
              });
              expect(created.status, JSON.stringify(created.body)).toBe(200);
              const token = yield* body(Token, created);
              cleanups.push(
                api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: token.id }),
              );
              keys.set(label, token.key);
              return yield* mcp.connect(token.key, `new-format-refusals-${label}`, {
                organization,
                mode: "model",
              });
            });
          const byName = `tools[${JSON.stringify(app.slug)}].ping`;
          const byId = `tools[${JSON.stringify(app.id)}].ping`;
          const missing = `missing-${suffix}`;
          const unknown = `tools[${JSON.stringify(missing)}].ping`;
          const sorted = (texts: ReadonlyArray<string>) => [...texts].sort();
          const pong = (measure: { readonly result: unknown }, step: string) =>
            expect(JSON.stringify(measure.result), step).toContain("pong v0");
          const refusedLikeUnknown = (client: Connection, label: string) =>
            Effect.gen(function* () {
              const baseline = yield* measured(
                client,
                `${label}: an app that does not exist`,
                unknown,
                "tools/call",
              );
              const named = yield* measured(
                client,
                `${label}: the app by its name`,
                byName,
                "tools/call",
              );
              const numbered = yield* measured(
                client,
                `${label}: the app by its id`,
                byId,
                "tools/call",
              );
              expect(JSON.stringify(baseline.result)).not.toContain("pong");
              expect(
                answer(named, app.slug),
                `${label}: by its name, an unknown app's answer`,
              ).toEqual(answer(baseline, missing));
              expect(
                answer(numbered, app.id),
                `${label}: by its id, an unknown app's answer`,
              ).toEqual(answer(baseline, missing));
              expect(
                sorted(named.texts),
                `${label}: by its name, exactly an unknown app's statements`,
              ).toEqual(sorted(baseline.texts));
              expect(
                sorted(numbered.texts),
                `${label}: by its id, exactly an unknown app's statements`,
              ).toEqual(sorted(baseline.texts));
              return { baseline, named, numbered };
            });

          const owner = yield* connect(actors.owner, "owner", actors.organization.id);
          pong(yield* measured(owner, "The owner's first call", byName), "the owner's first call");
          const readAhead = yield* measured(owner, "The owner's warm call", byName);
          pong(readAhead, "the owner's warm call");

          yield* setAudience(app.id, { kind: "private" });
          const member = yield* connect(actors.member, "member", actors.organization.id);
          const withoutAccess = yield* refusedLikeUnknown(member, "A member without access");

          yield* setAudience(app.id, { kind: "everyone" });
          const granted = yield* measured(member, "A member given access", byName);
          pong(granted, "a member given access is answered");
          const warm = yield* measured(member, "The member's warm call", byName);
          pong(warm, "the member's warm call is answered");
          yield* setAudience(app.id, { kind: "private" });
          const removed = yield* measured(
            member,
            "The member's next call after access was removed",
            byName,
            "tools/call",
          );
          const removedBaseline = yield* measured(
            member,
            "The member's call of an app that does not exist",
            unknown,
            "tools/call",
          );
          expect(
            answer(removed, app.slug),
            "the call after access was removed gets an unknown app's answer",
          ).toEqual(answer(removedBaseline, missing));

          yield* browser.login(actors.owner);
          const grant = yield* evidence.step(
            "Authorize an MCP client through browser consent",
            oauth.authorize,
          );
          const narrow = (policy: unknown) =>
            Effect.gen(function* () {
              const narrowed = yield* api.request(
                actors.owner,
                "POST",
                "/api/auth/mcp/grants/narrow",
                {
                  id: grant.grantId,
                  policy,
                },
              );
              expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
            });
          const client = yield* mcp.connect(
            Redacted.make(reveal(grant.tokens).access_token),
            "new-format-refusals-grant",
            { organization: actors.organization.id, mode: "model" },
          );
          yield* narrow({
            kind: "tools",
            apps: [
              { app: app.id, tools: { kind: "readOnly" } },
              { app: beside.id, tools: { kind: "all" } },
            ],
            approval: "client",
          });
          const fullCheck = yield* measured(client, "A grant of the app's read-only tools", byName);
          pong(fullCheck, "a grant of the app's read-only tools is answered");
          expect(
            readAhead.statements.map((statement) => statement.under),
            "a warm call admitted from its read-ahead lists no apps",
          ).not.toContain("sdk.apps.list");
          expect(
            fullCheck.statements.map((statement) => statement.under),
            "a grant that selects tools by what they do is admitted by the full check",
          ).toContain("sdk.apps.list");
          yield* narrow({
            kind: "tools",
            apps: [{ app: beside.id, tools: { kind: "all" } }],
            approval: "client",
          });
          const forbidden = yield* refusedLikeUnknown(
            client,
            "A grant whose policy leaves the app out",
          );

          const example = yield* readAppDirectory("packages/apps-next/example");
          const resumable = yield* deploy(actors.owner, `Resumes ${suffix}`, example);
          const doomed = yield* deploy(actors.owner, `Resumes deleted ${suffix}`, example);
          const lost = yield* deploy(actors.owner, `Resumes lost ${suffix}`, example);
          yield* setAudience(resumable.id, { kind: "everyone" });
          yield* setAudience(doomed.id, { kind: "everyone" });
          yield* setAudience(lost.id, { kind: "everyone" });
          const organizationPath = `/api/organizations/${actors.organization.id}`;
          const AccountsShown = Schema.Struct({
            id: Schema.String,
            accounts: Schema.Struct({
              declared: Schema.Array(Schema.Unknown),
              url: Schema.NullOr(Schema.String),
            }),
          });
          const deployAnswer = yield* api.request(
            actors.owner,
            "POST",
            `${organizationPath}/apps/${resumable.id}/deploy`,
            { files: example },
          );
          const singleAnswer = yield* api.request(
            actors.owner,
            "GET",
            `${organizationPath}/apps/${resumable.id}`,
          );
          const listed = yield* api.request(actors.owner, "GET", `${organizationPath}/apps`);
          const entries = (Array.isArray(listed.body) ? listed.body : []) as ReadonlyArray<unknown>;
          const entry = entries
            .filter(Schema.is(AccountsShown))
            .find((candidate) => candidate.id === resumable.id);
          const shownRoads = JSON.stringify({
            deploy: deployAnswer.body,
            single: singleAnswer.body,
            listed: entries.find(
              (candidate) =>
                typeof candidate === "object" &&
                candidate !== null &&
                "id" in candidate &&
                candidate.id === resumable.id,
            ),
          }).slice(0, 6_000);
          expect(Schema.is(AccountsShown)(singleAnswer.body), shownRoads).toBe(true);
          const single = yield* Schema.decodeUnknownEffect(AccountsShown)(singleAnswer.body);
          expect(single.accounts.declared.length, shownRoads).toBeGreaterThan(0);
          const deployed = yield* Schema.decodeUnknownEffect(Schema.Struct({ app: AccountsShown }))(
            deployAnswer.body,
          );
          expect(single.accounts, shownRoads).toEqual(deployed.app.accounts);
          expect(entry?.accounts, shownRoads).toEqual(deployed.app.accounts);
          const pendingOf = (
            target: typeof resumable,
            label: string,
            tool: string,
            input: unknown,
            want: (typeof Pending.Type)["status"],
          ) =>
            Effect.gen(function* () {
              let result = (yield* send(member, label, "call", {
                calls: { path: `tools[${JSON.stringify(target.slug)}].${tool}`, input },
              })).structuredContent;
              for (let round = 0; round < 3; round++) {
                const pending = yield* Schema.decodeUnknownEffect(Pending)(result);
                if (pending.status === want) return pending.requestId;
                result = (yield* send(member, `${label}: approve`, "resume", {
                  requestId: pending.requestId,
                  response: { action: "accept", content: {} },
                })).structuredContent;
              }
              return yield* Effect.die(new Error(`${label} never reached ${want}`));
            });
          const approval = {
            tool: "add_note",
            input: { text: "after access ended" },
            want: "approval-required",
            content: {},
          } as const;
          const question = {
            tool: "clear_notes",
            input: {},
            want: "input-required",
            content: { confirm: true },
          } as const;
          const afterRestart = {
            hidden: yield* pendingOf(
              resumable,
              "A question pending across a restart on the app",
              question.tool,
              question.input,
              question.want,
            ),
            deleted: yield* pendingOf(
              lost,
              "A question pending across a restart on an app about to be deleted",
              question.tool,
              question.input,
              question.want,
            ),
          };
          const asked = yield* Effect.forEach([approval, question], (kind) =>
            Effect.gen(function* () {
              const hidden = yield* pendingOf(
                resumable,
                `A pending ${kind.want} on the app`,
                kind.tool,
                kind.input,
                kind.want,
              );
              const deleted = yield* pendingOf(
                doomed,
                `A pending ${kind.want} on an app about to be deleted`,
                kind.tool,
                kind.input,
                kind.want,
              );
              return { kind, hidden, deleted };
            }),
          );
          yield* setAudience(resumable.id, { kind: "private" });
          const removedApp = yield* api.request(
            actors.owner,
            "DELETE",
            `/api/organizations/${actors.organization.id}/apps/${doomed.id}`,
          );
          expect(removedApp.status, JSON.stringify(removedApp.body)).toBe(200);
          const removedLost = yield* api.request(
            actors.owner,
            "DELETE",
            `/api/organizations/${actors.organization.id}/apps/${lost.id}`,
          );
          expect(removedLost.status, JSON.stringify(removedLost.body)).toBe(200);
          const resumed = yield* Effect.forEach(asked, ({ kind, hidden, deleted }) =>
            Effect.gen(function* () {
              const refused = yield* measuredTool(
                member,
                `Answer a ${kind.want} after access was removed`,
                "resume",
                { requestId: hidden, response: { action: "accept", content: kind.content } },
                "tools/call",
              );
              const baseline = yield* measuredTool(
                member,
                `Answer a ${kind.want} on a deleted app`,
                "resume",
                { requestId: deleted, response: { action: "accept", content: kind.content } },
                "tools/call",
              );
              const shown = (measure: typeof refused, app: typeof resumable, request: string) =>
                JSON.parse(
                  JSON.stringify(measure.result)
                    .replaceAll(request, "<request>")
                    .replaceAll(app.id, "<app>")
                    .replaceAll(app.slug, "<app>")
                    .replaceAll(/"durationMs":\d+/gu, '"durationMs":0')
                    .replaceAll(/call_[a-z0-9]+/gu, "<call>")
                    .replaceAll(/\b[0-9a-f]{32}\b/gu, "<reference>"),
                ) as unknown;
              expect(JSON.stringify(refused.result)).not.toContain("noted");
              expect(JSON.stringify(refused.result)).not.toContain("Deleted");
              expect(
                shown(refused, resumable, hidden),
                `answering a ${kind.want} after access was removed gets a deleted app's answer`,
              ).toEqual(shown(baseline, doomed, deleted));
              const accessRead = "select m.id, m.role, p.id as app, p.creator_id as creator";
              const withLinks = (text: string) =>
                text.includes("as granted, (select coalesce(json_agg(");
              const comparable = (texts: ReadonlyArray<string>) =>
                kind.want === "approval-required"
                  ? sorted(texts)
                  : sorted(texts.filter((text) => !text.startsWith(accessRead)));
              expect(
                refused.count,
                `answering a ${kind.want} after access was removed makes as many statements as on a deleted app`,
              ).toBe(baseline.count);
              expect(
                comparable(refused.texts),
                `answering a ${kind.want} after access was removed makes a deleted app's statements`,
              ).toEqual(comparable(baseline.texts));
              if (kind.want === "input-required") {
                const refusedAccess = refused.texts.filter((text) => text.startsWith(accessRead));
                const deletedAccess = baseline.texts.filter((text) => text.startsWith(accessRead));
                expect(
                  [refusedAccess.length, deletedAccess.length],
                  "each reads the caller's access once",
                ).toEqual([1, 1]);
                expect(
                  [refusedAccess.some(withLinks), deletedAccess.some(withLinks)],
                  "today's check reads access without links for an app it found with no account requirements, and with them for an app it did not find",
                ).toEqual([false, true]);
              }
              return { kind: kind.want, refused, baseline };
            }),
          );

          yield* serverControl("restart");
          const memberKey = keys.get("member");
          if (memberKey === undefined)
            return yield* Effect.die(new Error("The member's key is missing"));
          const restarted = yield* mcp.connect(memberKey, "new-format-refusals-member-after", {
            organization: actors.organization.id,
            mode: "model",
          });
          const lostRefused = yield* measuredTool(
            restarted,
            "Answer a question after a restart and after access was removed",
            "resume",
            {
              requestId: afterRestart.hidden,
              response: { action: "accept", content: question.content },
            },
            "tools/call",
          );
          const lostBaseline = yield* measured(
            restarted,
            "Call the same tool of an app that does not exist, after the restart",
            `tools[${JSON.stringify(missing)}].${question.tool}`,
            "tools/call",
          );
          const lostShown = (
            measure: typeof lostRefused,
            app: { readonly id: string; readonly slug: string },
            request: string,
          ) =>
            JSON.parse(
              JSON.stringify(measure.result)
                .replaceAll(request, "<request>")
                .replaceAll(app.id, "<app>")
                .replaceAll(app.slug, "<app>")
                .replaceAll(/"durationMs":\d+/gu, '"durationMs":0')
                .replaceAll(/call_[a-z0-9]+/gu, "<call>")
                .replaceAll(/\b[0-9a-f]{32}\b/gu, "<reference>"),
            ) as unknown;
          expect(JSON.stringify(lostRefused.result)).not.toContain("Deleted");
          expect(
            lostShown(lostRefused, resumable, afterRestart.hidden),
            "answering a question after a restart and after access was removed gets an unknown app's answer",
          ).toEqual(lostShown(lostBaseline, { id: missing, slug: missing }, afterRestart.deleted));

          const beyondUnknown = [...lostRefused.texts];
          for (const text of lostBaseline.texts) {
            const index = beyondUnknown.indexOf(text);
            expect(
              index,
              `after a restart the refused answer also makes: ${text}`,
            ).toBeGreaterThanOrEqual(0);
            beyondUnknown.splice(index, 1);
          }
          expect(
            beyondUnknown.map((text) => text.slice(0, 48)).sort(),
            "after a restart the refused answer makes an unknown app's statements, and reads the caller's retained request once and their name",
          ).toEqual(
            [
              "select id, app, origin, caller, caller_user, cal",
              'select name, email from "user" where id = $1',
            ].sort(),
          );
          yield* evidence.json("new-format-refusals.json", {
            resumed,
            afterRestart: {
              refused: { count: lostRefused.count, statements: lostRefused.statements },
              unknown: { count: lostBaseline.count, statements: lostBaseline.statements },
            },
            readAhead,
            withoutAccess,
            granted,
            warm,
            removed,
            removedBaseline,
            fullCheck,
            forbidden,
          });
        }).pipe(Effect.provide(Layer.mergeAll(McpOAuth.layer, McpClient.layer))),
      ),
    300_000,
  );
});
