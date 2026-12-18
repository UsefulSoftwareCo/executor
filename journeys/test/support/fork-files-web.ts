import { Effect, Predicate, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedPerson, HostedVisitor } from "../../src/implementation/harness.ts";
import { createSource } from "./hosted-apps.ts";
import { openSignedIn } from "./hosted.ts";
import { personToken } from "./people.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const quarterlyNotes = [
  "Quarterly notes",
  "",
  "The files an app keeps are named by handle.",
  "",
].join("\n");

export const meetingNotes = ["Meeting notes", "", "Agenda: the file lifetime.", ""].join("\n");

export const apiNotes = ["Uploaded by hand", "", "This file was put over the API.", ""].join("\n");

const appSource = (version: string) => ({
  "index.ts": `import { defineApp, object, query, router, string } from "apps";

const store = query(
  {
    description: "Keep some text as a file and return its handle",
    input: object({ text: string({ description: "The text to keep" }) }),
  },
  async (ctx, input) =>
    ctx.blobs.create(new TextEncoder().encode(input.text), { contentType: "text/plain" }),
);

export default defineApp({}, { tools: router({ store }) });
`,
  "package.json": `${JSON.stringify({ name: "keeper", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const deployKeeper = (person: HostedPerson, name: string) =>
  createSource(person, { name, files: appSource, deploy: true });

export const keepAs = (person: HostedVisitor, app: string, text: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      if (person.host === undefined)
        return yield* Effect.die(new Error("this journey's person is not signed in"));
      const session = yield* person.host.mcp;
      const kept = yield* session.callTool("call", {
        calls: { path: `tools.${app}.store`, input: { text } },
      });
      if (Predicate.hasProperty(kept, "isError") && kept.isError === true)
        return yield* Effect.die(new Error(`tools.${app}.store failed: ${JSON.stringify(kept)}`));
    }),
  ).pipe(Effect.orDie);

const FileEntry = Schema.Struct({
  id: Schema.String,
  contentType: Schema.String,
  size: Schema.Int,
  sha256: Schema.String,
  app: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) })),
});
export type FileEntry = typeof FileEntry.Type;
const FilesPage = Schema.Struct({ files: Schema.Array(FileEntry) });
const Link = Schema.Struct({ url: Schema.String });
const Settings = Schema.Struct({ ttlSeconds: Schema.Int });

const organizationUrl = (person: HostedVisitor) =>
  `${person.url}/api/organizations/${person.organization?.id ?? ""}`;

const call = (person: HostedVisitor, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      request.pipe(
        HttpClientRequest.setHeaders({ authorization: `Bearer ${personToken(person)}` }),
      ),
    );
    return { status: response.status, text: yield* response.text };
  }).pipe(Effect.orDie);

const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  what: string,
  answer: { readonly status: number; readonly text: string },
  status = 200,
) =>
  answer.status === status
    ? Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(answer.text).pipe(Effect.orDie)
    : Effect.die(new Error(`${what} answered ${answer.status}: ${answer.text}`));

export const filesOf = (person: HostedVisitor) =>
  call(person, HttpClientRequest.get(`${organizationUrl(person)}/files`)).pipe(
    Effect.flatMap((answer) => decode(FilesPage, "listing the files", answer)),
    Effect.map((page) => page.files),
  );

export const fileOf = (person: HostedVisitor, text: string) =>
  filesOf(person).pipe(
    Effect.flatMap((files) => {
      const found = files.find((file) => file.size === Buffer.byteLength(text));
      return found === undefined
        ? Effect.die(new Error(`no stored file is ${Buffer.byteLength(text)} bytes long`))
        : Effect.succeed(found);
    }),
  );

export const putOverApi = (person: HostedVisitor, text: string, contentType = "text/plain") =>
  call(
    person,
    HttpClientRequest.put(`${organizationUrl(person)}/files`).pipe(
      HttpClientRequest.setHeader("x-executor-content-type", contentType),
      HttpClientRequest.bodyText(text, "application/octet-stream"),
    ),
  ).pipe(
    Effect.flatMap((answer) =>
      answer.status === 201
        ? Effect.void
        : Effect.die(new Error(`uploading answered ${answer.status}: ${answer.text}`)),
    ),
  );

export const downloadLink = (person: HostedVisitor, id: string) =>
  call(
    person,
    HttpClientRequest.post(`${organizationUrl(person)}/files/${id}/download-url`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ expiresInSeconds: 600 }),
    ),
  ).pipe(
    Effect.flatMap((answer) => decode(Link, "minting a download link", answer)),
    Effect.map((link) => {
      const url = new URL(link.url);
      return `${person.url}${url.pathname}${url.search}`;
    }),
  );

export const fetchPlain = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.get(url));
    return { status: response.status, text: yield* response.text };
  }).pipe(Effect.orDie);

export const removeFile = (person: HostedVisitor, id: string) =>
  call(person, HttpClientRequest.delete(`${organizationUrl(person)}/files/${id}`)).pipe(
    Effect.flatMap((answer) =>
      answer.status === 204
        ? Effect.void
        : Effect.die(new Error(`deleting answered ${answer.status}: ${answer.text}`)),
    ),
  );

export const lifetimeSeconds = (person: HostedVisitor) =>
  call(person, HttpClientRequest.get(`${organizationUrl(person)}/blob-settings`)).pipe(
    Effect.flatMap((answer) => decode(Settings, "reading the file lifetime", answer)),
    Effect.map((settings) => settings.ttlSeconds),
  );

export const filesPath = (person: HostedVisitor) => `/org/${person.organization?.slug ?? ""}/files`;

export const openFiles = (web: Web, person: HostedVisitor, search = "") =>
  Effect.gen(function* () {
    yield* openSignedIn(web, person, `${filesPath(person)}${search}`);
    yield* web.act("see the Files page", (page) =>
      page
        .getByRole("table", { name: "Files" })
        .or(page.getByRole("heading", { name: "No files yet" }))
        .or(page.getByRole("heading", { name: "No files for this app" }))
        .first()
        .waitFor(),
    );
  });

export const openOrganizationTab = (web: Web, person: HostedVisitor, tab: string) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, person, `/org/${person.organization?.slug ?? ""}/settings?tab=${tab}`);
  });
