import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ProofManifestJson, type ProofManifest } from "../contracts/proof-manifest.ts";
import { CreatedBundle, proofStoreOrigin, type BundleToken } from "../contracts/proof-store.ts";
import { PublishFailed, githubOidcToken, readVerifiedBundle } from "./proof-publish.ts";

type Probe = {
  readonly name: string;
  readonly expected: number;
  readonly status: number;
  readonly answer: string;
};

const send = (
  request: HttpClientRequest.HttpClientRequest,
  oidc: Redacted.Redacted<string> | undefined,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      oidc === undefined
        ? request
        : request.pipe(HttpClientRequest.bearerToken(Redacted.value(oidc))),
    );
    return { status: response.status, answer: yield* response.text };
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(new PublishFailed({ message: `A probe failed to send: ${String(error)}` })),
    ),
  );

const create = (manifest: ProofManifest, oidc: Redacted.Redacted<string> | undefined) =>
  send(
    HttpClientRequest.post(`${proofStoreOrigin}/api/bundles`).pipe(
      HttpClientRequest.bodyText(
        Schema.encodeSync(ProofManifestJson)(manifest),
        "application/json",
      ),
    ),
    oidc,
  );

const put = (
  token: BundleToken | string,
  path: string,
  body: Uint8Array,
  oidc: Redacted.Redacted<string>,
) =>
  send(
    HttpClientRequest.put(`${proofStoreOrigin}/api/bundles/${token}/files/${path}`).pipe(
      HttpClientRequest.bodyUint8Array(body, "application/octet-stream"),
    ),
    oidc,
  );

export const probeRefusals = (input: {
  readonly directory: string;
  readonly sealedToken: string;
  readonly oidcRequest: { readonly url: string; readonly token: Redacted.Redacted<string> };
}) =>
  Effect.gen(function* () {
    const bundle = yield* readVerifiedBundle(input.directory);
    const manifest = bundle.manifest;
    const oidc = yield* githubOidcToken(input.oidcRequest);
    const foreignAudience = yield* githubOidcToken(input.oidcRequest, "https://example.test");
    const probes: Array<Probe> = [];
    const record = (name: string, expected: number, result: { status: number; answer: string }) =>
      Effect.sync(() =>
        probes.push({ name, expected, status: result.status, answer: result.answer.slice(0, 200) }),
      );

    yield* record("create without a token", 401, yield* create(manifest, undefined));
    yield* record(
      "create with a token minted for another audience",
      401,
      yield* create(manifest, foreignAudience),
    );
    yield* record(
      "create claiming another run",
      403,
      yield* create({ ...manifest, run: { ...manifest.run, id: "1" } }, oidc),
    );
    yield* record(
      "create claiming another tested commit",
      403,
      yield* create(
        { ...manifest, commits: { ...manifest.commits, tested: manifest.commits.base } },
        oidc,
      ),
    );
    yield* record(
      "create claiming pull request proof from a push run",
      403,
      yield* create({ ...manifest, subject: { _tag: "PullRequest", number: 5521 } }, oidc),
    );
    yield* record(
      "create a rehearsal for another branch",
      403,
      yield* create(
        { ...manifest, subject: { _tag: "Rehearsal", branch: "main", postedOn: 5521 } },
        oidc,
      ),
    );
    yield* record(
      "create claiming pass over a failing manifest",
      400,
      yield* create({ ...manifest, verdict: manifest.verdict === "pass" ? "fail" : "pass" }, oidc),
    );

    const opened = yield* create(manifest, oidc);
    yield* record("create the real manifest", 201, opened);
    const token = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CreatedBundle))(
      opened.answer,
    ).pipe(Effect.orElseSucceed(() => undefined)))?.token;
    const first = bundle.files.find((file) => file.path !== "index.html") ?? bundle.files[0]!;
    if (token === undefined)
      return yield* new PublishFailed({
        message: `The store did not open a bundle: ${opened.answer.slice(0, 200)}`,
      });
    const tampered = new Uint8Array(first.body);
    tampered[0] = (tampered[0]! + 1) % 256;
    yield* record(
      "upload bytes that do not match the manifest hash",
      400,
      yield* put(token, first.path, tampered, oidc),
    );
    yield* record(
      "upload a path the manifest does not list",
      400,
      yield* put(token, "evidence/extra/x.png", first.body, oidc),
    );
    yield* record(
      "seal before every file is uploaded",
      409,
      yield* send(HttpClientRequest.post(`${proofStoreOrigin}/api/bundles/${token}/seal`), oidc),
    );
    yield* record(
      "read a bundle that was never sealed",
      404,
      yield* send(HttpClientRequest.get(`${proofStoreOrigin}/b/${token}/`), undefined),
    );
    yield* record(
      "overwrite a file in the sealed bundle",
      404,
      yield* put(input.sealedToken, first.path, first.body, oidc),
    );
    yield* record(
      "list bundles",
      404,
      yield* send(HttpClientRequest.get(`${proofStoreOrigin}/b/`), undefined),
    );
    const unexpected = probes.filter((probe) => probe.status !== probe.expected);
    return { probes, unexpected: unexpected.length };
  });
