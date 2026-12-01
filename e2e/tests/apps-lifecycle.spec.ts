import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import type { Session } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { versionedApp } from "../support/lifecycle-apps.ts";
import { McpClient } from "../support/mcp-client.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Listed = Schema.Array(
  Schema.Struct({ id: Schema.String, hostDeployment: Schema.optional(Schema.String) }),
);
const Copied = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  copiedFrom: Schema.NullOr(Schema.Unknown),
});
const Workspace = Schema.Struct({
  revision: Schema.Struct({ commit: Schema.String }),
  files: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const History = Schema.Array(Schema.Struct({ commit: Schema.optional(Schema.String) }));
const Settings = Schema.Struct({
  settings: Schema.Array(Schema.Struct({ name: Schema.String, set: Schema.Boolean })),
});
const Catalog = Schema.Array(Schema.Struct({ name: Schema.String }));
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

const lifecycle = (publish: boolean) =>
  Effect.gen(function* () {
    const api = yield* Api,
      actors = yield* Actors,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const suffix = randomUUID().slice(0, 8);
    const home = `/api/organizations/${actors.organization.id}`;
    const removeLater = (actor: Session, prefix: string, app: string) =>
      Effect.addFinalizer(() =>
        api.request(actor, "DELETE", `${prefix}/apps/${app}`).pipe(Effect.ignore),
      );
    const agent = (actor: Session, organization: string, label: string) =>
      Effect.gen(function* () {
        const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
          name: label,
        });
        expect(issued.status, JSON.stringify(issued.body)).toBe(200);
        const key = yield* body(Token, issued);
        yield* Effect.addFinalizer(() =>
          api
            .request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id })
            .pipe(Effect.ignore),
        );
        const client = yield* mcp.connect(key.key, label, { organization, mode: "model" });
        return (slug: string, tool: string, input: unknown = {}) =>
          Effect.gen(function* () {
            const send = (name: string, args: unknown) =>
              client.use(`${label} ${tool} on ${slug}`, (c, signal) =>
                c.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                  signal,
                  timeout: 300_000,
                }),
              );
            let answer = yield* send("call", {
              calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input },
            });
            const pending = Schema.decodeUnknownOption(Pending)(answer.structuredContent);
            if (pending._tag === "Some")
              answer = yield* send("resume", {
                requestId: pending.value.requestId,
                response: { action: "accept", content: {} },
              });
            return answer.structuredContent;
          });
      });
    const answered = (content: unknown) =>
      Schema.decodeUnknownOption(Called)(content).pipe((found) =>
        found._tag === "Some" ? found.value.execution.value.value : undefined,
      );

    const packageName = `@${actors.organization.slug}.executor.community/notes-${suffix}`;
    const example = yield* readAppDirectory("packages/apps-next/example");
    const files = [
      ...example.map((file) =>
        file.path === "package.json"
          ? {
              ...file,
              content: JSON.stringify({
                ...(JSON.parse(file.content) as Record<string, unknown>),
                name: packageName,
                private: undefined,
              }),
            }
          : file,
      ),
      { path: "ui/public/kept.txt", content: "a retained public file" },
    ];
    const deployed = yield* api.request(actors.owner, "POST", `${home}/apps/deploy`, {
      name: `Notes ${suffix}`,
      files,
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const parent = yield* body(Deployed, deployed);
    yield* removeLater(actors.owner, home, parent.id);
    const asOwner = yield* agent(actors.owner, actors.organization.id, "lifecycle-owner");
    expect(
      answered(yield* asOwner(parent.slug, "add_note", { text: "the publisher's own note" })),
    ).toBeDefined();
    const secret = yield* api.request(
      actors.owner,
      "PUT",
      `/dashboard/api/apps-host/apps/${parent.id}/settings/WEBHOOK_SECRET`,
      { value: `secret-${suffix}` },
    );
    expect(secret.status, JSON.stringify(secret.body)).toBe(200);
    const elsewhere = publish
      ? yield* Effect.gen(function* () {
          const other = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Installs ${suffix}`,
              slug: `installs-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );
          const away = `/api/organizations/${other.id}`;
          const head = yield* body(
            Workspace,
            yield* api.request(actors.owner, "GET", `${home}/apps/${parent.id}/workspace`),
          );
          const published = yield* api.request(
            actors.owner,
            "POST",
            `${home}/apps/${parent.id}/publication`,
            { commit: head.revision.commit },
          );
          expect(published.status, JSON.stringify(published.body)).toBe(200);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", `${home}/app-publications/unpublish`, {
                package: packageName,
              })
              .pipe(Effect.ignore),
          );
          const catalog = yield* body(
            Catalog,
            yield* api.request(
              actors.member,
              "GET",
              `${away}/app-publications?name=${encodeURIComponent(packageName)}`,
            ),
          );
          const installed = yield* api.request(actors.member, "POST", `${away}/apps/copies`, {
            from: { package: packageName, commit: head.revision.commit },
            name: `Installed notes ${suffix}`,
          });
          expect(installed.status, JSON.stringify(installed.body)).toBe(200);
          const install = yield* body(Copied, installed);
          yield* removeLater(actors.member, away, install.id);
          const asMember = yield* agent(actors.member, other.id, "lifecycle-installer");
          const installNotes = answered(yield* asMember(install.slug, "list_notes"));
          const installHistory = yield* body(
            History,
            yield* api.request(actors.member, "GET", `${away}/apps/${install.id}/history`),
          );
          const installSettings = yield* api.request(
            actors.member,
            "GET",
            `/dashboard/api/apps-host/apps/${install.id}/settings`,
          );
          const installAccounts = yield* api.request(
            actors.member,
            "GET",
            `/dashboard/api/apps-host/apps/${install.id}/accounts`,
          );
          expect(
            catalog.map((entry) => entry.name),
            "the other organisation's catalog lists the package",
          ).toContain(packageName);
          expect(installNotes, "the install has its own empty notes").toEqual([]);
          expect(
            installHistory.length,
            "the install's history starts at the published commit",
          ).toBe(1);
          expect(installSettings.status, JSON.stringify(installSettings.body)).toBe(200);
          expect(
            (yield* body(Settings, installSettings)).settings.find(
              (setting) => setting.name === "WEBHOOK_SECRET",
            )?.set,
            "the publisher's setting value does not travel with the package",
          ).toBe(false);
          expect(installAccounts.status, JSON.stringify(installAccounts.body)).toBe(200);
          expect(
            JSON.stringify(installAccounts.body),
            "no account is linked in the installing organisation",
          ).not.toMatch(/"linked":\s*true/u);
          return {
            packageName,
            published: { status: published.status, body: published.body },
            catalog,
            install,
            installNotes,
            installHistory,
            installSettings: { status: installSettings.status, body: installSettings.body },
            installAccounts: { status: installAccounts.status, body: installAccounts.body },
          };
        })
      : undefined;

    const copied = yield* api.request(actors.owner, "POST", `${home}/apps/copies`, {
      from: { app: parent.id },
      name: `Copied notes ${suffix}`,
    });
    expect(copied.status, JSON.stringify(copied.body)).toBe(200);
    const copy = yield* body(Copied, copied);
    yield* removeLater(actors.owner, home, copy.id);
    const copyNotes = answered(yield* asOwner(copy.slug, "list_notes"));
    const parentNotes = answered(yield* asOwner(parent.slug, "list_notes"));
    const copySettings = yield* body(
      Settings,
      yield* api.request(actors.owner, "GET", `/dashboard/api/apps-host/apps/${copy.id}/settings`),
    );
    const copyHistory = yield* body(
      History,
      yield* api.request(actors.owner, "GET", `${home}/apps/${copy.id}/history`),
    );
    const copySource = yield* body(
      Workspace,
      yield* api.request(actors.owner, "GET", `${home}/apps/${copy.id}/workspace`),
    );

    const versionsName = `Versions ${suffix}`;
    const firstDeploy = yield* api.request(actors.owner, "POST", `${home}/apps/deploy`, {
      name: versionsName,
      files: versionedApp(false),
    });
    expect(firstDeploy.status, JSON.stringify(firstDeploy.body)).toBe(200);
    const versioned = yield* body(Deployed, firstDeploy);
    yield* removeLater(actors.owner, home, versioned.id);
    const live = Effect.gen(function* () {
      const listed = yield* body(Listed, yield* api.request(actors.owner, "GET", `${home}/apps`));
      const found = listed.find((entry) => entry.id === versioned.id)?.hostDeployment;
      expect(found, "the app host serves the app").toBeDefined();
      return found ?? "";
    });
    const firstVersion = yield* live;
    answered(yield* asOwner(versioned.slug, "add_item", { text: "kept across versions" }));
    const secondDeploy = yield* api.request(
      actors.owner,
      "POST",
      `${home}/apps/${versioned.id}/deploy`,
      { files: versionedApp(true) },
    );
    expect(secondDeploy.status, JSON.stringify(secondDeploy.body)).toBe(200);
    const secondVersion = yield* live;
    expect(secondVersion).not.toBe(firstVersion);
    const back = yield* api.request(actors.owner, "POST", `${home}/apps/${versioned.id}/activate`, {
      version: firstVersion,
      expectedVersion: secondVersion,
    });
    const afterBack = {
      items: answered(yield* asOwner(versioned.slug, "count_items")),
      tags: answered(yield* asOwner(versioned.slug, "count_tags")),
    };
    const forward = yield* api.request(
      actors.owner,
      "POST",
      `${home}/apps/${versioned.id}/activate`,
      { version: secondVersion, expectedVersion: yield* live },
    );
    const afterForward = {
      items: answered(yield* asOwner(versioned.slug, "count_items")),
      tags: answered(yield* asOwner(versioned.slug, "count_tags")),
    };

    yield* evidence.json("lifecycle.json", {
      elsewhere,
      copy,
      copyNotes,
      parentNotes,
      copySettings,
      copyHistory,
      back: { status: back.status, body: back.body },
      afterBack,
      forward: { status: forward.status, body: forward.body },
      afterForward,
    });

    expect(copy.id).not.toBe(parent.id);
    expect(JSON.stringify(copy.copiedFrom), "the copy names its parent").toContain(parent.id);
    expect(copyNotes, "the copy's database starts empty").toEqual([]);
    expect(parentNotes, "the parent keeps its rows").toMatchObject([
      { text: "the publisher's own note" },
    ]);
    expect(
      copySettings.settings.find((setting) => setting.name === "WEBHOOK_SECRET")?.set,
      "no setting value is copied",
    ).toBe(false);
    expect(copyHistory.length, "the copy's history is fresh").toBe(1);
    expect(
      copySource.files.map((file) => file.path),
      "retained public files are copied as source",
    ).toContain("ui/public/kept.txt");

    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const warnings = (
      back.body as { readonly warnings?: ReadonlyArray<{ code: string; message: string }> }
    ).warnings;
    expect(
      warnings?.find((warning) => warning.code === "UnknownMigrations")?.message,
      "the answer says the newer migration stays",
    ).toContain("0002_create_tags");
    expect(afterBack.items, "the earlier version answers with the rows the app had").toBe(1);
    expect(afterBack.tags, "the later version's tool is gone").toBeUndefined();
    expect(forward.status, JSON.stringify(forward.body)).toBe(200);
    expect(
      (forward.body as { readonly warnings?: unknown }).warnings,
      "going forward again keeps every migration, so nothing to warn about",
    ).toBeUndefined();
    expect(afterForward).toEqual({ items: 1, tags: 0 });
  }).pipe(Effect.provide(McpClient.layer));

layer(HostedLive, { excludeTestServices: true })("A new-format app's life cycle", (it) => {
  it.effect(
    scenarios.cloudAppsLifecycle.title,
    (context) => withHostedCase(context, lifecycle(true)),
    600_000,
  );
  it.effect(
    scenarios.selfHostAppsHostLifecycle.title,
    (context) => withHostedCase(context, lifecycle(false)),
    600_000,
  );
});
