import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  callsRecorded,
  type RecordedApp,
  type ApiDriver,
  type BrowserDriver,
  type CatalogFeedStandIn,
  type StandIn,
  type StandInDeliveries,
  observeDeliveries,
  type StandInExchange,
  standIn,
  standInBeside,
  type StandInBeside,
  standInExchanges,
  startCatalogFeed,
  type CliDriver,
  currentSession,
  type DesktopDriver,
  type DesktopTarget,
  openDesktop,
  evidenceFiles,
  httpRecorder,
  type HttpExchange,
  hostedHost,
  type HostedInvitee,
  inviteToOrganization,
  registerSelfHostInvitee,
  signInCloudByEmail,
  signInCloudInvitee,
  signInSelfHost,
  signInSelfHostAgain,
  startSelfHost,
  olderDataArchive,
  olderDataFacts,
  unpackOlderData,
  JourneyResult,
  JourneyStepFailed,
  hostNetworkChanged,
  type LocalInstance,
  type McpDriver,
  type OAuthAgent,
  openOAuthAgent,
  freshConnectionHttpClient,
  launchBrowser,
  makeNormaliser,
  type Normaliser,
  journeyVerdict,
  markMemoryKills,
  memoryKillsSince,
  timeScale,
  serviceHandle,
  type ServiceHandle,
  openAgent,
  openApi,
  openBrowser,
  openCli,
  evidenceSubdirectory,
  startLocal,
} from "@executor-js/lab";
import {
  Cause,
  Clock,
  Config,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  Redacted,
  Schema,
  Scope,
} from "effect";
import { randomBytes } from "node:crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { inject } from "vitest";
import type { ToolCallStatus } from "@executor-js/hosted-server/tool-call-log";
import { diff } from "node:util";
import { fileURLToPath } from "node:url";
import { isApiSurface, isWebSurface, type Journey } from "../contracts/journey.ts";
import { leftOutItems } from "../contracts/left-out.ts";
import type { JourneyHosted } from "./hosted-setup.ts";

import { undeclaredOrder } from "./listings.ts";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const recordedRoot = process.env.JOURNEY_RECORDED_DIR ?? `${repository}journeys/test/__journeys__`;
const recorded = (journey: string, file: string) => `${recordedRoot}/${journey}/${file}`;

export interface HostedMail {
  readonly to: ReadonlyArray<string>;
  readonly subject: string;
  readonly text?: string | null | undefined;
  readonly html?: string | null | undefined;
}

export interface OtherOrganization {
  readonly organization: { readonly id: string; readonly slug: string };
  readonly apiKey: Redacted.Redacted<string>;
}

export interface HostedVisitor {
  readonly product: "self-host" | "cloud";
  readonly url: string;
  readonly email: string;
  readonly password: Redacted.Redacted<string>;
  readonly organization: { readonly id: string; readonly slug: string } | undefined;
  readonly cookies: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  readonly apiKey: Redacted.Redacted<string> | undefined;
  readonly nextMail: (after: number) => Effect.Effect<HostedMail, JourneyStepFailed>;
  readonly exchanges: Effect.Effect<ReadonlyArray<HttpExchange>>;
  readonly host: ReturnType<typeof hostedHost> | undefined;
}

export interface HostedInvitation {
  readonly id: string;
}

export interface HostedPerson extends HostedVisitor {
  readonly restart: Effect.Effect<void, unknown>;
  readonly otherOrganization: Effect.Effect<OtherOrganization, unknown>;
  readonly npmRegistry: string | undefined;
  readonly inviteeEmail: string;
  readonly unique: string;
  readonly invite: (role: "member" | "admin") => Effect.Effect<HostedInvitation, JourneyStepFailed>;
  readonly callsRecorded: (
    app: RecordedApp,
    statuses: ReadonlyArray<ToolCallStatus>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly invitee: (
    invitation: HostedInvitation,
    options: { readonly join: boolean },
  ) => Effect.Effect<HostedVisitor, JourneyStepFailed>;
}

export type SelfHostPerson = HostedPerson;

const setupFailed = (step: string) => (cause: unknown) =>
  new JourneyStepFailed({
    surface: "browser",
    step,
    detail: cause instanceof Error ? cause.message : String(cause),
  });

const Delivered = Schema.Struct({
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  html: Schema.optional(Schema.NullOr(Schema.String)),
});

const hostedTargets = (): JourneyHosted => {
  const provided = inject("journeyHosted");
  return provided ?? {};
};

const cookiePairs = (setCookies: ReadonlyArray<string>) =>
  setCookies.flatMap((header) => {
    const [pair] = header.split(";");
    const at = pair?.indexOf("=") ?? -1;
    return pair === undefined || at < 1
      ? []
      : [{ name: pair.slice(0, at).trim(), value: pair.slice(at + 1).trim() }];
  });

const recordedBodies = (path: string) =>
  path.startsWith("/api/auth/oauth2/") || path.startsWith("/.well-known/");

const settings = Effect.gen(function* () {
  return {
    evidence: yield* Config.String("JOURNEY_EVIDENCE_DIR"),
    product: yield* Config.String("JOURNEY_PRODUCT").pipe(Config.withDefault(repository)),
    commit: yield* Config.String("JOURNEY_COMMIT"),
    dirty: yield* Config.Boolean("JOURNEY_DIRTY").pipe(Config.withDefault(false)),
  };
}).pipe(
  Effect.mapError(
    (error) =>
      new Error(
        `Run journeys through \`bun run journeys\`, which sets JOURNEY_EVIDENCE_DIR and JOURNEY_COMMIT: ${error.message}`,
      ),
  ),
  Effect.orDie,
);

export type JourneyServices =
  | Scope.Scope
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient;

type CheckpointId<J extends Journey> = J["checkpoints"][number]["id"];

export interface JourneyWebView<J extends Journey> extends Omit<BrowserDriver, "checkpoint"> {
  readonly checkpoint: (id: CheckpointId<J>) => Effect.Effect<string, unknown>;
}

export interface WebViewOptions {
  readonly name: string;
  readonly hands: (url: URL) => boolean;
}

export interface JourneyWeb<J extends Journey> extends JourneyWebView<J> {
  readonly webView: (
    options: WebViewOptions,
  ) => Effect.Effect<JourneyWebView<J>, JourneyStepFailed, Scope.Scope>;
}

export interface JourneyDesktop<J extends Journey> extends Omit<DesktopDriver, "checkpoint"> {
  readonly checkpoint: (
    id: CheckpointId<J>,
    target: DesktopTarget,
    masked?: ReadonlyArray<{
      readonly text: string;
      readonly as: string;
      readonly because: string;
    }>,
  ) => Effect.Effect<string, unknown>;
}

export interface JourneyContext<J extends Journey> {
  readonly local: J["instance"] extends "local" ? LocalInstance : undefined;
  readonly hosted: J["instance"] extends "self-host" | "cloud"
    ? HostedPerson
    : J extends { readonly signsInTo: string }
      ? HostedPerson
      : undefined;
  readonly selfHost: J["instance"] extends "self-host" ? HostedPerson : undefined;
  readonly service: J["instance"] extends "service" | "desktop" ? ServiceHandle : undefined;
  readonly cli: CliDriver;
  readonly web: J["surface"] extends "local-web" | "cloud-web" | "self-host-web"
    ? JourneyWeb<J>
    : J["browser"] extends string
      ? JourneyWeb<J>
      : J extends { readonly personIn: string }
        ? JourneyWeb<J>
        : undefined;
  readonly mcp: J["surface"] extends "mcp"
    ? McpDriver
    : J extends { readonly agent: string }
      ? McpDriver
      : undefined;
  readonly catalog: J extends { readonly catalog: string } ? CatalogFeedStandIn : undefined;
  readonly provider: J extends { readonly provider: string } ? StandIn : undefined;
  readonly client: J extends { readonly client: string } ? OAuthAgent : undefined;
  readonly deliveries: J extends { readonly provider: string } ? StandInDeliveries : undefined;
  readonly api: J["surface"] extends "local-api" | "cloud-api" | "self-host-api"
    ? ApiDriver
    : undefined;
  readonly desktop: J["surface"] extends "desktop" ? JourneyDesktop<J> : undefined;
  readonly normaliser: Normaliser;
}

const changedLines = (expected: string, received: string) =>
  diff(expected.split("\n"), received.split("\n")).flatMap(([change, line]) =>
    change === 0 ? [] : [`${change === 1 ? "-" : "+"} ${line}`],
  );

const failureDetail = (cause: Cause.Cause<unknown>) => {
  const first = Cause.squash(cause);
  const text = first instanceof Error ? first.message : String(first);
  const expected = first instanceof Error ? Reflect.get(first, "expected") : undefined;
  const actual = first instanceof Error ? Reflect.get(first, "actual") : undefined;
  const changes =
    typeof expected === "string" && typeof actual === "string"
      ? ["Recorded (-) against this run (+):", ...changedLines(expected, actual)]
      : [];
  return [...text.split("\n").slice(0, 20), ...changes.slice(0, 41)].join("\n");
};

const failureKind = (cause: Cause.Cause<unknown>, after: string) => {
  const first = Cause.squash(cause);
  const name = first instanceof Error ? first.name : "";
  return {
    at: after,
    kind:
      name === "AssertionError" || Schema.isSchemaError(first)
        ? ("assertion" as const)
        : Schema.is(JourneyStepFailed)(first) && first.step === hostNetworkChanged
          ? ("environment" as const)
          : Schema.is(JourneyStepFailed)(first)
            ? ("step" as const)
            : ("other" as const),
  };
};

const run = <J extends Journey>(
  declaration: J,
  body: (context: JourneyContext<J>) => Effect.Effect<void, unknown, JourneyServices>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* settings;
    const directory = path.join(config.evidence, evidenceSubdirectory, declaration.id);
    yield* fs.remove(directory, { recursive: true, force: true });
    yield* fs.makeDirectory(directory, { recursive: true });
    const started = yield* Clock.currentTimeMillis;
    const killsBefore = markMemoryKills();
    const captured: Array<string> = [];
    let failedAt: { at: string; kind: "tree" | "transcript" } | undefined;
    let networkChanged: Effect.Effect<ReadonlyArray<string>> = Effect.succeed([]);
    let recordingEnds: Effect.Effect<void> = Effect.void;
    let paths: Record<string, string> = { [directory]: "<journey>" };
    let normaliser = makeNormaliser({ t0: undefined, paths });
    const masking = (more: Readonly<Record<string, string>>) => {
      paths = { ...paths, ...more };
      normaliser = makeNormaliser({ t0: undefined, paths });
    };

    const journey = Effect.gen(function* () {
      const standIns: Array<Effect.Effect<ReadonlyArray<StandInExchange>>> = [];
      const catalog = declaration.catalog === "stand-in" ? yield* startCatalogFeed : undefined;
      if (catalog !== undefined) standIns.push(catalog.exchanges);
      const strict = declaration.providerTokens === "issued-only";
      const providerHere =
        declaration.provider === undefined || declaration.instance === "self-host"
          ? undefined
          : yield* standIn(declaration.provider, { strict });
      const besideProvider: Array<StandInBeside> = [];
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          if (standIns.length === 0) return;
          const exchanges = (yield* Effect.all(standIns)).flat();
          yield* fs.writeFileString(
            path.join(
              directory,
              declaration.instance === "self-host" || declaration.instance === "cloud"
                ? "stand-ins.json"
                : "http.json",
            ),
            `${JSON.stringify(normaliser.value(exchanges), null, 2)}\n`,
          );
        }).pipe(Effect.ignore),
      );
      const olderData =
        declaration.olderData !== undefined &&
        (declaration.instance === "local" || declaration.instance === "self-host")
          ? olderDataArchive(declaration.instance, declaration.olderData)
          : undefined;
      const localData = path.join(directory, "instance", "data");
      if (declaration.instance === "local" && olderData !== undefined) {
        yield* fs.makeDirectory(localData, { recursive: true, mode: 0o700 });
        yield* unpackOlderData(olderData, localData);
      }
      const local =
        declaration.instance === "local"
          ? yield* startLocal({
              checkout: config.product,
              dataDirectory: localData,
              logFile: path.join(directory, "instance", "server.log"),
              environment: {
                ...(catalog === undefined ? {} : { EXECUTOR_CATALOG_URL: catalog.url }),
                ...(declaration.limits === undefined
                  ? {}
                  : {
                      EXECUTOR_MCP_TIMEOUT_MS: String(declaration.limits.timeoutMs),
                      EXECUTOR_MCP_MAX_TOOL_CALLS: String(declaration.limits.maxToolCalls),
                    }),
              },
            })
          : undefined;
      const signedIn = declaration.person !== "none";
      const unique = randomBytes(6).toString("hex");
      const product =
        declaration.instance === "self-host" || declaration.instance === "cloud"
          ? declaration.instance
          : declaration.signsInTo;
      const hosted =
        product === "self-host"
          ? yield* Effect.gen(function* () {
              const image = hostedTargets().selfHostImage;
              if (image === undefined)
                return yield* Effect.die(
                  new Error(
                    `${declaration.id} needs the self-host image, which bun run journeys builds when a selected journey declares instance "self-host"`,
                  ),
                );
              const registryEvidence = path.join(directory, "npm-registry");
              const npmRegistry =
                declaration.npmRegistry === "stand-in"
                  ? yield* Effect.gen(function* () {
                      const packed = hostedTargets().selfHostRegistry;
                      if (packed === undefined)
                        return yield* Effect.die(
                          new Error(
                            `${declaration.id} needs the apps package the npm registry stand-in serves, which bun run journeys packs when a selected journey declares instance "self-host"`,
                          ),
                        );
                      yield* fs.makeDirectory(registryEvidence, { recursive: true });
                      for (const file of ["package.json", "package.tgz"])
                        yield* fs.copyFile(
                          path.join(packed.directory, file),
                          path.join(registryEvidence, file),
                        );
                      return { packed: packed.directory, evidence: registryEvidence };
                    })
                  : undefined;
              const older = olderData === undefined ? undefined : yield* olderDataFacts(olderData);
              const recorder = yield* httpRecorder({
                recordBodies: recordedBodies,
                ...(older === undefined ? {} : { port: Number(new URL(older.url).port) }),
              });
              const providerService = declaration.provider;
              const settings = {
                image,
                environment: { BETTER_AUTH_URL: recorder.url, EXECUTOR_DISABLE_ANALYTICS: "1" },
                ...(npmRegistry === undefined ? {} : { npmRegistry }),
                besides:
                  providerService === undefined
                    ? []
                    : [
                        (network) =>
                          standInBeside(network, {
                            service: providerService,
                            strict,
                            logFile: path.join(directory, "stand-in", "server.log"),
                          }).pipe(
                            Effect.tap((started) =>
                              Effect.sync(() => {
                                besideProvider.push(started);
                              }),
                            ),
                          ),
                      ],
              } satisfies Omit<Parameters<typeof startSelfHost>[0], "logFile">;
              const instance = yield* startSelfHost({
                ...settings,
                logFile: path.join(directory, "instance", "server.log"),
                ...(olderData === undefined ? {} : { olderData }),
              });
              const scope = yield* Effect.scope;
              const guard = currentSession()?.egress;
              for (const started of besideProvider) {
                const origin = new URL(started.origin);
                masking({ [origin.host]: "<stand-in>" });
                if (guard !== undefined)
                  yield* Effect.acquireRelease(
                    Effect.sync(() => guard.standInSocket(origin.hostname, Number(origin.port))),
                    (release) => Effect.sync(release),
                  );
                const ledger: Array<StandInExchange> = [];
                yield* Effect.addFinalizer(() =>
                  standInExchanges(started.standIn).pipe(
                    Effect.map((all) => {
                      ledger.push(...all);
                    }),
                  ),
                );
                standIns.push(Effect.sync(() => [...ledger]));
              }
              yield* recorder.target(instance.url);
              recordingEnds = recorder.ended;
              yield* fs
                .writeFileString(
                  path.join(directory, "instance", "container.txt"),
                  `${instance.container}\n`,
                )
                .pipe(Effect.ignore);
              const email = older?.email ?? "person@example.com";
              const inviteeEmail = "member@example.com";
              const password = Redacted.make(older?.password ?? randomBytes(12).toString("hex"));
              const session = !signedIn
                ? undefined
                : older === undefined
                  ? yield* signInSelfHost({
                      baseUrl: recorder.url,
                      email,
                      password,
                      organization: "Lab",
                    })
                  : yield* signInSelfHostAgain({
                      baseUrl: recorder.url,
                      email,
                      password,
                      apiKey: Redacted.make(older.apiKey),
                    });
              if (session !== undefined) {
                masking({ [session.organization.id]: "<organization>" });
                yield* recorder.setupDone;
              }
              const exchanges = recorder.exchanges;
              yield* Effect.addFinalizer(() =>
                exchanges.pipe(
                  Effect.flatMap((all) =>
                    fs.writeFileString(
                      path.join(directory, "http.json"),
                      `${JSON.stringify(normaliser.value(all), null, 2)}\n`,
                    ),
                  ),
                  Effect.ignore,
                ),
              );
              const noMail = () =>
                Effect.fail(
                  new JourneyStepFailed({
                    surface: "browser",
                    step: "read mail",
                    detail: "self-host sends no mail in journeys",
                  }),
                );
              return {
                product: "self-host",
                url: recorder.url,
                npmRegistry: instance.npmRegistry,
                email,
                password,
                organization: session?.organization,
                cookies: cookiePairs(session?.setCookies ?? []),
                apiKey: session?.apiKey,
                host:
                  session === undefined
                    ? undefined
                    : hostedHost({ product: "self-host", baseUrl: recorder.url, session }),
                nextMail: noMail,
                exchanges,
                restart: Effect.gen(function* () {
                  yield* instance.halt;
                  const again = yield* startSelfHost({
                    ...settings,
                    logFile: path.join(directory, "instance", "server-restarted.log"),
                    template: instance.volume,
                  });
                  yield* recorder.target(again.url);
                }).pipe(Scope.provide(scope), Effect.provide(NodeServices.layer)),
                otherOrganization: Effect.die(
                  new Error(
                    "self-host has one organization: first-run setup creates it and the server refuses to create another (allowUserToCreateOrganization: false)",
                  ),
                ),
                inviteeEmail,
                unique,
                callsRecorded: (app, statuses) =>
                  session === undefined
                    ? Effect.die(new Error(`${declaration.id}'s person is not signed in`))
                    : callsRecorded({ baseUrl: recorder.url, session, app, statuses }),
                invite: (role) =>
                  session === undefined
                    ? Effect.die(new Error(`${declaration.id}'s person is not signed in`))
                    : inviteToOrganization({
                        baseUrl: recorder.url,
                        session,
                        email: inviteeEmail,
                        role,
                      }).pipe(Effect.mapError(setupFailed(`invite ${inviteeEmail}`))),
                invitee: (invitation) =>
                  Effect.gen(function* () {
                    const inviteePassword = Redacted.make("lab-member-password");
                    const joined: HostedInvitee = yield* registerSelfHostInvitee({
                      baseUrl: recorder.url,
                      name: "Lab Member",
                      email: inviteeEmail,
                      password: inviteePassword,
                      invitation: invitation.id,
                    }).pipe(Effect.mapError(setupFailed(`register ${inviteeEmail}`)));
                    return {
                      product: "self-host",
                      url: recorder.url,
                      email: inviteeEmail,
                      password: inviteePassword,
                      organization: session?.organization,
                      cookies: cookiePairs(joined.setCookies),
                      apiKey: undefined,
                      host: undefined,
                      nextMail: noMail,
                      exchanges,
                    } satisfies HostedVisitor;
                  }),
              } satisfies HostedPerson;
            })
          : product === "cloud"
            ? yield* Effect.gen(function* () {
                const cloud = hostedTargets().cloud;
                if (cloud === undefined)
                  return yield* Effect.die(
                    new Error(
                      `${declaration.id} needs Cloud, which bun run journeys starts when a selected journey declares instance "cloud"`,
                    ),
                  );
                const client = yield* HttpClient.HttpClient;
                const email = `person-${unique}@example.com`;
                const inviteeEmail = `member-${unique}@example.com`;
                const mailTo = (address: string) => (after: number) =>
                  client
                    .execute(
                      HttpClientRequest.get(`${cloud.control}/mail/next`).pipe(
                        HttpClientRequest.setUrlParams({ to: address, after: String(after) }),
                      ),
                    )
                    .pipe(
                      Effect.flatMap((response) => response.text),
                      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Delivered))),
                      Effect.mapError(
                        (error) =>
                          new JourneyStepFailed({
                            surface: "browser",
                            step: `read the mail sent to ${address}`,
                            detail: String(error),
                          }),
                      ),
                    );
                const nextMail = mailTo(email);
                const session = signedIn
                  ? yield* signInCloudByEmail({
                      baseUrl: cloud.url,
                      email,
                      team: `Lab ${unique}`,
                      sentBefore: 0,
                      nextMail: (_address, after) => nextMail(after),
                    })
                  : undefined;
                const otherUnique = randomBytes(6).toString("hex");
                const otherEmail = `person-${otherUnique}@example.com`;
                masking({
                  [email]: "<person>",
                  [`Person ${unique.charAt(0).toUpperCase()}${unique.slice(1)}`]: "<person-name>",
                  [`Lab ${unique}`]: "<team>",
                  [inviteeEmail]: "<member>",
                  [`person-${unique}`]: "<person-handle>",
                  [`member-${unique}`]: "<member-handle>",
                  [`lab-${unique}`]: "<team-slug>",
                  [unique]: "<unique>",
                  [`Member ${unique.charAt(0).toUpperCase()}${unique.slice(1)}`]: "<member-name>",
                  [otherEmail]: "<other-person>",
                  [`Person ${otherUnique.charAt(0).toUpperCase()}${otherUnique.slice(1)}`]:
                    "<other-person-name>",
                  [`Lab ${otherUnique}`]: "<other-team>",
                  ...(session === undefined
                    ? {}
                    : {
                        [session.organization.id]: "<organization>",
                        [session.organization.slug]: "<team-slug>",
                      }),
                });
                const otherOrganization = yield* Effect.cached(
                  Effect.gen(function* () {
                    const other = yield* signInCloudByEmail({
                      baseUrl: cloud.url,
                      email: otherEmail,
                      team: `Lab ${otherUnique}`,
                      sentBefore: 0,
                      nextMail: (_address, after) =>
                        client
                          .execute(
                            HttpClientRequest.get(`${cloud.control}/mail/next`).pipe(
                              HttpClientRequest.setUrlParams({
                                to: otherEmail,
                                after: String(after),
                              }),
                            ),
                          )
                          .pipe(
                            Effect.flatMap((response) => response.text),
                            Effect.flatMap(
                              Schema.decodeUnknownEffect(Schema.fromJsonString(Delivered)),
                            ),
                          ),
                    });
                    masking({
                      [other.organization.id]: "<other-organization>",
                      [other.organization.slug]: "<other-team-slug>",
                    });
                    return { organization: other.organization, apiKey: other.apiKey };
                  }),
                );
                return {
                  product: "cloud",
                  url: cloud.url,
                  npmRegistry: undefined,
                  email,
                  password: Redacted.make(""),
                  organization: session?.organization,
                  cookies: cookiePairs(session?.setCookies ?? []),
                  apiKey: session?.apiKey,
                  host:
                    session === undefined
                      ? undefined
                      : hostedHost({ product: "cloud", baseUrl: cloud.url, session }),
                  nextMail,
                  exchanges: Effect.succeed([]),
                  restart: Effect.die(new Error("every Cloud journey in a run shares one Cloud")),
                  otherOrganization,
                  inviteeEmail,
                  unique,
                  callsRecorded: (app, statuses) =>
                    session === undefined
                      ? Effect.die(new Error(`${declaration.id}'s person is not signed in`))
                      : callsRecorded({ baseUrl: cloud.url, session, app, statuses }),
                  invite: (role) =>
                    session === undefined
                      ? Effect.die(new Error(`${declaration.id}'s person is not signed in`))
                      : inviteToOrganization({
                          baseUrl: cloud.url,
                          session,
                          email: inviteeEmail,
                          role,
                        }).pipe(Effect.mapError(setupFailed(`invite ${inviteeEmail}`))),
                  invitee: (invitation, options) =>
                    Effect.gen(function* () {
                      const joined: HostedInvitee = yield* signInCloudInvitee({
                        baseUrl: cloud.url,
                        email: inviteeEmail,
                        invitation: invitation.id,
                        accept: options.join,
                        sentBefore: 1,
                        nextMail: (_address, after) => mailTo(inviteeEmail)(after),
                      }).pipe(Effect.mapError(setupFailed(`sign in ${inviteeEmail}`)));
                      return {
                        product: "cloud",
                        url: cloud.url,
                        email: inviteeEmail,
                        password: Redacted.make(""),
                        organization: options.join ? session?.organization : undefined,
                        cookies: cookiePairs(joined.setCookies),
                        apiKey: undefined,
                        host: undefined,
                        nextMail: mailTo(inviteeEmail),
                        exchanges: Effect.succeed([]),
                      } satisfies HostedVisitor;
                    }),
                } satisfies HostedPerson;
              })
            : undefined;
      const selfHost = hosted?.product === "self-host" ? hosted : undefined;
      const beside = besideProvider[0];
      const provider = providerHere ?? beside?.standIn;
      if (providerHere !== undefined) standIns.push(standInExchanges(providerHere));
      const deliveries =
        beside !== undefined
          ? beside.deliveries
          : providerHere === undefined
            ? undefined
            : yield* observeDeliveries(providerHere);
      if (deliveries !== undefined) standIns.push(deliveries.exchanges);
      const apiKey = local === undefined ? undefined : yield* local.apiKey;
      const serviceData = path.join(directory, "instance", "data");
      const service =
        declaration.instance === "service" || declaration.instance === "desktop"
          ? yield* serviceHandle(serviceData)
          : undefined;
      const desktopData = declaration.instance === "desktop" ? serviceData : undefined;
      const driver = yield* openCli({
        checkout: config.product,
        directory: path.join(directory, declaration.surface === "cli" ? "" : "setup-cli"),
        host: local?.url ?? hosted?.url,
        apiKey,
        normaliser,
        ...(service === undefined ? {} : { service: { dataDirectory: serviceData } }),
      });
      let loggedIn = false;
      const file = `journeys/test/${declaration.id.split(".")[0]}.journey.ts`;
      const claim = path.join(
        config.evidence,
        evidenceSubdirectory,
        "hosted",
        "cli-sign-in-cloud.txt",
      );
      const signs = (args: ReadonlyArray<string>) =>
        args[0] !== "login"
          ? Effect.void
          : Effect.gen(function* () {
              loggedIn = true;
              if (hosted?.product !== "cloud") return;
              yield* fs.makeDirectory(path.dirname(claim), { recursive: true });
              yield* fs
                .writeFileString(claim, file, { flag: "wx" })
                .pipe(Effect.catch(() => Effect.void));
              const owner = yield* fs.readFileString(claim);
              if (owner !== file)
                return yield* Effect.die(
                  new Error(
                    `${declaration.id} runs executor login against Cloud, but ${owner} already does in this run. ` +
                      "The CLI keeps sign-ins in the machine's keyring keyed only by host, and every Cloud journey shares one host, " +
                      "so journeys in two files would read and delete each other's sign-in. " +
                      `Put Cloud journeys that sign the CLI in into ${owner}, whose journeys run one after another.`,
                  ),
                );
            }).pipe(Effect.orDie);
      const cli: CliDriver = {
        ...driver,
        run: (args, options) => Effect.andThen(signs(args), driver.run(args, options)),
        start: (args, options) => Effect.andThen(signs(args), driver.start(args, options)),
      };
      if (hosted !== undefined)
        yield* Effect.addFinalizer(() =>
          Effect.suspend(() => (loggedIn ? cli.forgetSignIns(hosted.url) : Effect.void)),
        );
      const stamp = {
        commit: config.commit,
        dirty: config.dirty,
        journey: declaration.id,
      };
      const web =
        isWebSurface(declaration.surface) ||
        declaration.browser !== undefined ||
        declaration.personIn !== undefined
          ? yield* Effect.gen(function* () {
              const browser = yield* launchBrowser;
              const reachable = besideProvider.map((started) => started.origin);
              const driver = yield* openBrowser({
                browser,
                directory,
                stamp,
                normaliser,
                reachable,
                ...(hosted === undefined ||
                (declaration.provider === undefined && declaration.instance !== "desktop")
                  ? {}
                  : { product: hosted.url }),
              });
              const views: Array<Effect.Effect<ReadonlyArray<string>>> = [];
              const checkpointOn = (shownOn: BrowserDriver) => (id: string) =>
                Effect.gen(function* () {
                  const declared = declaration.checkpoints.find((entry) => entry.id === id);
                  if (declared === undefined)
                    return yield* Effect.die(
                      new Error(`${declaration.id} declares no checkpoint ${id}`),
                    );
                  const shown = yield* shownOn.checkpoint(
                    id,
                    declared.behavior,
                    declared.unordered?.items,
                  );
                  captured.push(id);
                  const unordered = undeclaredOrder(shown.tree, declared.unordered?.items);
                  if (unordered.length > 0)
                    return yield* Effect.die(
                      new Error(`${declaration.id} checkpoint ${id} ${unordered.join("; ")}`),
                    );
                  yield* Effect.promise(() =>
                    expect(`${shown.tree}\n`).toMatchFileSnapshot(
                      recorded(declaration.id, `${id}.aria.yml`),
                    ),
                  ).pipe(
                    Effect.tapDefect(() =>
                      Effect.sync(() => {
                        failedAt = { at: id, kind: "tree" };
                      }),
                    ),
                  );
                  return shown.tree;
                });
              const product = local?.url ?? hosted?.url;
              const webView = (options: WebViewOptions) =>
                Effect.gen(function* () {
                  const view = yield* openBrowser({
                    browser,
                    directory: path.join(directory, "web-views", options.name),
                    checkpoints: path.join(directory, evidenceFiles.checkpoints),
                    stamp,
                    normaliser,
                    reachable,
                    hands: options.hands,
                    ...(product === undefined ? {} : { product }),
                  });
                  views.push(view.networkChanged);
                  return {
                    ...view,
                    get page() {
                      return view.page;
                    },
                    checkpoint: checkpointOn(view),
                  } satisfies JourneyWebView<J>;
                }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fs),
                  Effect.provideService(Path.Path, path),
                );
              networkChanged = Effect.suspend(() =>
                Effect.all([driver.networkChanged, ...views]).pipe(Effect.map((all) => all.flat())),
              );
              return {
                ...driver,
                get page() {
                  return driver.page;
                },
                checkpoint: checkpointOn(driver),
                webView,
              } satisfies JourneyWeb<J>;
            })
          : undefined;
      const clientMcpUrl =
        local?.mcpUrl ?? (hosted === undefined ? undefined : `${hosted.url}/mcp`);
      const client =
        declaration.client === "oauth" && clientMcpUrl !== undefined
          ? yield* openOAuthAgent({ mcpUrl: clientMcpUrl, directory, normaliser })
          : undefined;
      if (client !== undefined) standIns.push(client.exchanges);
      const assertTree = (id: string, tree: string) =>
        Effect.promise(() =>
          expect(`${tree}\n`).toMatchFileSnapshot(recorded(declaration.id, `${id}.aria.yml`)),
        ).pipe(
          Effect.tapDefect(() =>
            Effect.sync(() => {
              failedAt = { at: id, kind: "tree" };
            }),
          ),
        );
      const desktop =
        declaration.surface === "desktop" && desktopData !== undefined
          ? yield* Effect.gen(function* () {
              const browser = yield* launchBrowser;
              const driver = yield* openDesktop({
                checkout: config.product,
                directory,
                dataDirectory: desktopData,
                browser,
                stamp,
                normaliser,
                ...(hosted?.product === "cloud"
                  ? { environment: { EXECUTOR_DESKTOP_CLOUD_ORIGIN: hosted.url } }
                  : {}),
              });
              const checkpoint = (
                id: string,
                target: DesktopTarget,
                masked: ReadonlyArray<{ readonly text: string; readonly as: string }> = [],
              ) =>
                Effect.gen(function* () {
                  const declared = declaration.checkpoints.find((entry) => entry.id === id);
                  if (declared === undefined)
                    return yield* Effect.die(
                      new Error(`${declaration.id} declares no checkpoint ${id}`),
                    );
                  const shown = yield* driver.checkpoint(
                    id,
                    declared.behavior,
                    target,
                    declared.unordered?.items,
                    masked,
                  );
                  captured.push(id);
                  const unordered = undeclaredOrder(shown.tree, declared.unordered?.items);
                  if (unordered.length > 0)
                    return yield* Effect.die(
                      new Error(`${declaration.id} checkpoint ${id} ${unordered.join("; ")}`),
                    );
                  yield* assertTree(id, shown.tree);
                  return shown.tree;
                });
              return { ...driver, checkpoint } satisfies JourneyDesktop<J>;
            })
          : undefined;
      const agentTarget =
        local !== undefined && apiKey !== undefined
          ? { mcpUrl: local.mcpUrl, apiKey }
          : hosted?.apiKey !== undefined
            ? { mcpUrl: `${hosted.url}/mcp`, apiKey: hosted.apiKey }
            : undefined;
      const mcp =
        (declaration.surface === "mcp" || declaration.agent !== undefined) &&
        agentTarget !== undefined
          ? yield* openAgent({
              ...agentTarget,
              directory,
              normaliser,
              mode: declaration.agent ?? "model",
            })
          : undefined;
      const opened = !isApiSurface(declaration.surface)
        ? undefined
        : local !== undefined && apiKey !== undefined
          ? yield* openApi({
              host: "local",
              url: local.url,
              base: "/v1",
              credential: { label: "the server's API key", value: apiKey },
              secrets: [],
              directory,
              normaliser: () => normaliser,
            })
          : hosted?.apiKey !== undefined && hosted.organization !== undefined
            ? yield* openApi({
                host: hosted.product,
                url: hosted.url,
                base: `/api/organizations/${hosted.organization.id}`,
                credential: { label: "this organization's token", value: hosted.apiKey },
                secrets: [],
                directory,
                normaliser: () => normaliser,
              })
            : yield* Effect.die(
                new Error(`${declaration.id} is an API journey with no signed-in instance`),
              );
      const declaredLeftOut = new Set<string>(
        (declaration.leavesOut ?? []).map((item) => leftOutItems[item].label),
      );
      const api =
        opened === undefined
          ? undefined
          : ({
              ...opened,
              request: (method, target, options) =>
                Effect.gen(function* () {
                  const undeclared = (options?.leftOut ?? []).filter(
                    (entry) => !declaredLeftOut.has(entry.label),
                  );
                  if (undeclared.length > 0)
                    return yield* Effect.die(
                      new Error(
                        `${declaration.id} leaves out ${undeclared.map((entry) => entry.label).join(", ")} without declaring it in leavesOut`,
                      ),
                    );
                  return yield* opened.request(method, target, options);
                }),
            } satisfies ApiDriver);
      yield* Effect.addFinalizer(() => Effect.suspend(() => recordingEnds));
      yield* body({
        local,
        hosted,
        selfHost,
        service,
        cli,
        web,
        mcp,
        catalog,
        provider,
        client,
        deliveries,
        api,
        desktop,
        normaliser,
      } as unknown as JourneyContext<J>);
      if (desktop !== undefined) {
        yield* desktop.finish;
        const unread = yield* desktop.unread;
        if (unread.length > 0)
          return yield* Effect.die(
            new Error(`${declaration.id} left what the app showed unread:\n${unread.join("\n")}`),
          );
      }
      const declared = declaration.checkpoints.map((entry) => entry.id);
      if (declared.join(" ") !== captured.join(" "))
        return yield* Effect.die(
          new Error(
            `${declaration.id} declares checkpoints [${declared.join(", ")}] but reached [${captured.join(", ")}]`,
          ),
        );
      if (!isWebSurface(declaration.surface) && declaration.surface !== "desktop") {
        const transcript = yield* (api ?? mcp ?? cli).transcript;
        yield* Effect.promise(() =>
          expect(transcript).toMatchFileSnapshot(
            recorded(declaration.id, evidenceFiles.transcript),
          ),
        ).pipe(
          Effect.tapDefect(() =>
            Effect.sync(() => {
              failedAt = { at: "transcript", kind: "transcript" };
            }),
          ),
        );
      }
    }).pipe(Effect.scoped);

    let noVerdict: string | undefined;
    yield* journey.pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          if (Exit.isSuccess(exit))
            for (const kept of [
              "instance/data",
              "instance/backups",
              "desktop/profile",
              "desktop/home",
            ])
              yield* fs
                .remove(path.join(directory, kept), { recursive: true, force: true })
                .pipe(Effect.ignore);
          const ended = yield* Clock.currentTimeMillis;
          const changed = yield* networkChanged;
          const kills = memoryKillsSince(killsBefore);
          const surfaced =
            failedAt ??
            failureKind(
              Exit.isFailure(exit) ? exit.cause : Cause.empty,
              isWebSurface(declaration.surface) || declaration.surface === "desktop"
                ? (captured.at(-1) ?? "start")
                : "transcript",
            );
          const verdict = journeyVerdict(
            Exit.isSuccess(exit)
              ? { passed: true }
              : { passed: false, surfaced, detail: failureDetail(exit.cause) },
            changed,
            kills,
          );
          if (Exit.isSuccess(exit) && verdict.status === "failed") noVerdict = verdict.detail;
          const result: JourneyResult = {
            journey: declaration.id,
            commit: config.commit,
            ...verdict,
            ...(changed.length === 0 ? {} : { abortedForNetworkChange: changed.length }),
            ...(kills.count === kills.suspected
              ? {}
              : { killedForMemory: kills.count - kills.suspected }),
            durationMs: ended - started,
            startedAtMs: started,
            ...(timeScale() === 1 ? {} : { timeScale: timeScale() }),
            checkpoints: [...captured],
          };
          yield* fs
            .writeFileString(
              path.join(directory, evidenceFiles.result),
              `${Schema.encodeSync(Schema.fromJsonString(JourneyResult))(result)}\n`,
            )
            .pipe(Effect.ignore);
        }),
      ),
    );
    if (noVerdict !== undefined) return yield* Effect.die(new Error(noVerdict));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, freshConnectionHttpClient)));

const only = process.env.JOURNEY_ONLY?.split(",");

export const journey = <J extends Journey>(
  declaration: J,
  body: (context: JourneyContext<J>) => Effect.Effect<void, unknown, JourneyServices>,
) =>
  only !== undefined && !only.includes(declaration.id)
    ? undefined
    : it.live(`${declaration.id}: ${declaration.title} [${declaration.proves.join(", ")}]`, () =>
        run(declaration, body),
      );
