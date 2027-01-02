import type { MarkdownReader } from "@executor-js/sdk/core";
import {
  PageBuilder,
  PageStore,
  PublicRateLimit,
  VersionStore,
  defaultHostLimits,
  makeAppsHost,
  noPageBuilder,
  withAppsHost,
  workerSocket,
  type AppsHostOptions,
  type SourceBlob,
} from "@executor-js/apps-host/portable";
import { HostPaths } from "@executor-js/apps-host/contracts/host-api";
import { filesUnavailable } from "@executor-js/apps-host/stores/files-unavailable";
import {
  r2BuildStore,
  r2PageStore,
  r2PlatformVendorStore,
  r2VersionStore,
  type R2BucketLike,
} from "@executor-js/apps-host/stores/r2";
import { OrganizationSlug } from "@executor-js/hosted-server/organization";
import type { appAddresses } from "@executor-js/hosted-server/app-ui";
import { makeExecutorStorage, type App, type Executor } from "@executor-js/sdk/core";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { stoppedForMemory } from "../implementation/lean-retry.ts";
import type { CloudAddressOf } from "./app-domain-status-apps.ts";

export interface CloudAppsHostBindings {
  readonly APPS_HOST: { fetch(request: Request): Promise<Response> };
  readonly APPS_BUILDER: { fetch(request: Request): Promise<Response> };
  readonly STORE: R2BucketLike;
  readonly AUTH: string;
}

const organizationOf = (owner: string) =>
  owner.startsWith("organization:") ? owner.slice("organization:".length) : owner;

export const cloudAppsHostSend =
  (bindings: CloudAppsHostBindings) =>
  (request: Request): Promise<Response> =>
    HostPaths.parse(new URL(request.url).pathname)?.kind === "build"
      ? bindings.APPS_BUILDER.fetch(request)
      : bindings.APPS_HOST.fetch(request);

const noMarkdownReader: MarkdownReader = () =>
  Effect.die(
    new Error("No Markdown parser in this Worker, so it cannot check a deploy's setup help"),
  );

export const withCloudAppsHost = (
  bindings: CloudAppsHostBindings,
  sql: SqlClient.SqlClient,
  addresses: ReturnType<typeof appAddresses>,
  address: CloudAddressOf,
  publicFileBlob: SourceBlob,
  accounts?: AppsHostOptions["accounts"],
  background?: AppsHostOptions["background"],
  afterAnswer?: AppsHostOptions["afterAnswer"],
  publicRateLimit?: PublicRateLimit["Service"],
  markdown: MarkdownReader = noMarkdownReader,
) =>
  Effect.fn(function* (executor: Executor) {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    const pages = yield* Effect.all({
      store: Effect.service(PageStore),
      builder: Effect.service(PageBuilder),
      versions: Effect.service(VersionStore),
    }).pipe(
      Effect.provide(
        Layer.mergeAll(r2PageStore(bindings.STORE), r2VersionStore(bindings.STORE), noPageBuilder),
      ),
    );
    const send = cloudAppsHostSend(bindings);
    const stores = {
      builds: r2BuildStore(bindings.STORE),
      vendor: r2PlatformVendorStore(bindings.STORE, "host"),
      files: filesUnavailable("Executor Cloud"),
    };
    const teamOf = (app: App) =>
      Effect.gen(function* () {
        const id = organizationOf(app.owner);
        const rows = yield* sql<{
          readonly slug: string;
        }>`select slug from organization where id = ${id}`;
        const slug = yield* Schema.decodeUnknownEffect(OrganizationSlug)(rows[0]?.slug);
        return { id, slug };
      });
    const appUrl = (app: App) =>
      Effect.gen(function* () {
        const team = yield* teamOf(app);
        return yield* (yield* address.flat(team))
          ? addresses.flatOrigin(app)
          : addresses.origin(app, team.slug);
      }).pipe(
        Effect.mapError(
          (cause) =>
            new Error(
              `The address of app ${app.id} could not be worked out from its organisation (${String(cause)}), so it is not given one rather than a wrong one.`,
            ),
        ),
        Effect.orDie,
      );
    return yield* withAppsHost({
      markdown,
      start: () =>
        Effect.succeed(
          makeAppsHost(
            {
              origin: "http://apps-host.internal",
              secret: bindings.AUTH,
              send,
              socket: workerSocket(send),
              stoppedForMemory: (cause, lean) =>
                cause instanceof Error && stoppedForMemory(cause.message, lean),
            },
            stores,
          ),
        ),
      sql,
      toolSearch: storage.toolSearch,
      appUrl,
      identity: (owner) => ({
        user: { id: "executor" },
        organization: { id: organizationOf(owner) },
      }),
      pages: { ...pages, rateLimit: publicRateLimit, sourceBlob: publicFileBlob },
      hostLimits: defaultHostLimits,
      startup: "request",
      addressStatus: (app) =>
        teamOf(app).pipe(
          Effect.mapError(
            (cause) =>
              new Error(
                `Whether app ${app.id}'s address answers could not be read, because its organisation could not be read (${String(cause)}).`,
              ),
          ),
          Effect.orDie,
          Effect.flatMap(address.status),
        ),
      ...(accounts === undefined ? {} : { accounts }),
      ...(background === undefined ? {} : { background }),
      ...(afterAnswer === undefined ? {} : { afterAnswer }),
    })(executor);
  });
