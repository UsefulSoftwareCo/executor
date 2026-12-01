import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect } from "@effect/vitest";
import { Effect, Layer, Ref, Schedule, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { type AppsHost, appFiles, googleSource } from "./google-apps.ts";
import { googleEmulator, type GoogleEmulator } from "./google-emulator.ts";
import { serverControl } from "./server-control.ts";

const pages = "/dashboard/api/apps-host/apps";

const Held = Schema.Struct({ holdId: Schema.String, sendsAt: Schema.Finite });
const HeldState = Schema.Struct({
  holdId: Schema.String,
  state: Schema.String,
  sentId: Schema.NullOr(Schema.String),
});
const SentList = Schema.Struct({
  messages: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
});

const SentMessage = Schema.Struct({
  payload: Schema.Struct({
    headers: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  }),
});

interface Seen {
  readonly at: number;
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly withheld: boolean;
}

const gmailInFront = (emulator: GoogleEmulator) =>
  Effect.gen(function* () {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([]);
    const withholdSends = yield* Ref.make(1);
    const http = yield* HttpClient.HttpClient;
    const forward = HttpRouter.add(
      "*",
      "/*",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://in-front.internal");
        const body = request.method === "GET" ? "" : yield* request.text;
        const headers: Record<string, string> = {};
        for (const name of ["authorization", "content-type", "accept"]) {
          const value = request.headers[name];
          if (value !== undefined) headers[name] = value;
        }
        const outgoing = HttpClientRequest.make(request.method as "GET")(
          `${emulator.base}${url.pathname}${url.search}`,
        ).pipe(
          HttpClientRequest.setHeaders(headers),
          body === ""
            ? (same) => same
            : HttpClientRequest.bodyText(body, headers["content-type"] ?? "application/json"),
        );
        const answered = yield* http.execute(outgoing);
        const text = yield* answered.text;
        const isSend = request.method === "POST" && url.pathname.endsWith("/messages/send");
        const withhold =
          isSend &&
          answered.status === 200 &&
          (yield* Ref.getAndUpdate(withholdSends, (n) => n - 1)) > 0;
        yield* Ref.update(seen, (all) => [
          ...all,
          {
            at: Date.now(),
            method: request.method,
            path: url.pathname,
            query: url.searchParams.get("q") ?? "",
            withheld: withhold,
          },
        ]);
        if (withhold) return yield* Effect.never;
        return HttpServerResponse.text(text, {
          status: answered.status,
          contentType: answered.headers["content-type"] ?? "application/json",
        });
      }),
    );
    const services = yield* Layer.build(
      HttpRouter.serve(forward, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
      ),
    );
    const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
    if (!("port" in server.address)) return yield* Effect.die("The proxy must listen on TCP");
    return { host: `127.0.0.1:${server.address.port}`, seen: Ref.get(seen) };
  });

export const gmailSendAcrossHostDeath = <E, R>(
  connect: (label: string) => Effect.Effect<AppsHost, E, R>,
  label: string,
) =>
  Effect.gen(function* () {
    const agent = yield* connect(label);
    const emulator = yield* googleEmulator({
      name: `gmail-death-${randomUUID().slice(0, 8)}`,
      redirectUri: yield* agent.oauthCallback,
    });
    const ada = { email: `ada-${randomUUID().slice(0, 8)}@example.com`, name: "Ada Lovelace" };
    yield* emulator.addUser(ada);
    const oauthClient = yield* agent.saveOAuthClient(emulator);
    const inFront = yield* gmailInFront(emulator);
    const source = googleSource(emulator)
      .replaceAll(
        `hosts: [${JSON.stringify(emulator.host)}]`,
        `hosts: [${JSON.stringify(emulator.host)}, ${JSON.stringify(inFront.host)}]`,
      )
      .replace(
        `export const gmailApi = ${JSON.stringify(emulator.gmailApi)};`,
        `export const gmailApi = ${JSON.stringify(`http://${inFront.host}/gmail/v1/users/me`)};`,
      );
    expect(source, "the app talks to Gmail through the proxy").toContain(inFront.host);
    const files = (yield* appFiles("gmail/step-2", emulator)).map((file) =>
      file.path === "google.ts" ? { ...file, content: source } : file,
    );
    const app = yield* agent.deploy("An agent deploys the Gmail app's hold step", {
      name: "Gmail",
      files,
    });
    yield* Effect.addFinalizer(() => agent.removeApp(app).pipe(Effect.orDie));
    yield* agent.link(emulator, {
      app: app.id,
      oauthClient,
      email: ada.email,
      requirement: "gmail",
      scope: "user",
      label: "Work Gmail",
    });
    const set = yield* agent.send("PUT", `${pages}/${app.id}/settings/SEND_HOLD`, {
      value: "5 seconds",
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);

    const subject = `Once across a host death ${randomUUID().slice(0, 8)}`;
    const held = yield* agent
      .call("Send one email, held for five seconds", app.slug, "send_mail", {
        to: "grace@example.com",
        subject,
        body: "This should arrive once.",
      })
      .pipe(
        Effect.flatMap(({ execution }) => Schema.decodeUnknownEffect(Held)(execution.value.value)),
        Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
      );

    const read = yield* emulator.readAs(ada.email);
    const sentCopies = read("/gmail/v1/users/me/messages?labelIds=SENT").pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(SentList)),
      Effect.flatMap((list) =>
        Effect.forEach(list.messages ?? [], (entry) =>
          read(`/gmail/v1/users/me/messages/${entry.id}?format=metadata`).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(SentMessage)),
            Effect.map((message) => ({
              id: entry.id,
              subject:
                message.payload.headers.find((header) => header.name === "Subject")?.value ?? "",
            })),
          ),
        ),
      ),
      Effect.map((messages) =>
        messages.filter((message) => message.subject === subject).map((message) => message.id),
      ),
    );

    const withheld = yield* inFront.seen.pipe(
      Effect.flatMap((all) =>
        all.some((entry) => entry.withheld)
          ? Effect.succeed(all)
          : Effect.fail("Gmail has not taken the send yet" as const),
      ),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
    expect(yield* sentCopies, "Gmail took the send, and its answer is held back").toHaveLength(1);
    const diedAt = Date.now();
    yield* serverControl("kill");
    yield* serverControl("start").pipe(
      Effect.catchDefect((defect) => Effect.fail(defect)),
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
      Effect.orDie,
    );

    const afterTheRestart = yield* connect(`${label}-after-restart`);
    const after = yield* afterTheRestart
      .call("Where the held send is, after the host died", app.slug, "held_sends", {})
      .pipe(
        Effect.flatMap(({ execution }) =>
          Schema.decodeUnknownEffect(Schema.Array(HeldState))(execution.value.value),
        ),
        Effect.flatMap((rows) => {
          const mine = rows.find((row) => row.holdId === held.holdId);
          return mine !== undefined && mine.state !== "held" && mine.state !== "cancelling"
            ? Effect.succeed(mine)
            : Effect.fail(`the hold is ${mine?.state ?? "missing"}` as const);
        }),
        Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 60 }),
      );
    const seen = yield* inFront.seen;
    const replayed = seen.filter((entry) => entry.at > diedAt);
    const copies = yield* sentCopies;
    yield* agent.evidence.json("the-send-across-the-host-death.json", {
      holdId: held.holdId,
      after,
      copies,
      beforeTheDeath: withheld,
      afterTheDeath: replayed,
    });
    expect(
      replayed.length,
      "after the restart the app came back to the send it had not finished",
    ).toBeGreaterThan(0);
    expect(after.state).toBe("sent");
    expect(copies, "the email Gmail took before the host died is sent once").toHaveLength(1);
    expect(after.sentId).toBe(copies[0]);
  });
