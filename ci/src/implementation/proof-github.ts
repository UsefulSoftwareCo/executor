import { Effect, Redacted, Ref, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

export class GithubFailed extends Schema.TaggedError<GithubFailed>()("GithubFailed", {
  message: Schema.String,
}) {}

const PullRequest = Schema.Struct({ head: Schema.Struct({ sha: Schema.String }) });
const Comment = Schema.Struct({
  id: Schema.Number,
  html_url: Schema.String,
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  user: Schema.NullOr(Schema.Struct({ login: Schema.String, type: Schema.String })),
});
const Comments = Schema.Array(Comment);
const CommitStatus = Schema.Struct({ id: Schema.Number, url: Schema.String });
const CommitStatuses = Schema.Array(
  Schema.Struct({ context: Schema.String, state: Schema.String }),
);

export const actionsBot = "github-actions[bot]";

export const makeGithub = (input: {
  readonly repository: string;
  readonly token: Redacted.Redacted<string>;
  readonly apiUrl: string;
}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const calls = yield* Ref.make(0);
    const call = <S extends Schema.Top>(
      schema: S,
      request: HttpClientRequest.HttpClientRequest,
      what: string,
    ) =>
      Effect.gen(function* () {
        yield* Ref.update(calls, (count) => count + 1);
        const response = yield* client.execute(
          request.pipe(
            HttpClientRequest.bearerToken(Redacted.value(input.token)),
            HttpClientRequest.setHeaders({
              accept: "application/vnd.github+json",
              "x-github-api-version": "2022-11-28",
              "user-agent": "executor-proof-publisher",
            }),
          ),
        );
        if (response.status >= 300) {
          const text = yield* response.text;
          return yield* new GithubFailed({
            message: `${what} returned ${response.status}: ${text.slice(0, 300)}`,
          });
        }
        return {
          body: yield* Schema.decodeUnknownEffect(schema)(yield* response.json),
          link: response.headers["link"],
        };
      }).pipe(
        Effect.catchIf(
          (error) => !Schema.is(GithubFailed)(error),
          (error) => Effect.fail(new GithubFailed({ message: `${what} failed: ${String(error)}` })),
        ),
      );
    const repo = `${input.apiUrl}/repos/${input.repository}`;

    const pullRequestHead = (number: number) =>
      call(
        PullRequest,
        HttpClientRequest.get(`${repo}/pulls/${number}`),
        "Reading the pull request",
      ).pipe(Effect.map(({ body }) => body.head.sha));

    const findProofComment = (number: number, marker: string) =>
      Effect.gen(function* () {
        let url: string | undefined = `${repo}/issues/${number}/comments?per_page=100`;
        while (url !== undefined) {
          const page: { body: typeof Comments.Type; link: string | undefined } = yield* call(
            Comments,
            HttpClientRequest.get(url),
            "Listing comments",
          );
          const found = page.body.find(
            (comment) =>
              comment.user?.login === actionsBot && (comment.body ?? "").startsWith(marker),
          );
          if (found !== undefined) return found;
          url = /<([^>]+)>;\s*rel="next"/u.exec(page.link ?? "")?.[1];
        }
        return undefined;
      });

    const upsertComment = (number: number, existing: number | undefined, body: string) =>
      (existing === undefined
        ? call(
            Comment,
            HttpClientRequest.post(`${repo}/issues/${number}/comments`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ body }),
            ),
            "Creating the proof comment",
          )
        : call(
            Comment,
            HttpClientRequest.patch(`${repo}/issues/comments/${existing}`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ body }),
            ),
            "Updating the proof comment",
          )
      ).pipe(Effect.map(({ body }) => body));

    const setStatus = (status: {
      readonly sha: string;
      readonly state: "pending" | "success" | "failure" | "error";
      readonly targetUrl: string;
      readonly description: string;
    }) =>
      call(
        CommitStatus,
        HttpClientRequest.post(`${repo}/statuses/${status.sha}`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            context: "proof",
            state: status.state,
            target_url: status.targetUrl,
            description: status.description.slice(0, 140),
          }),
        ),
        "Setting the proof status",
      ).pipe(Effect.map(({ body }) => body));

    const proofStatusOf = (sha: string) =>
      call(
        CommitStatuses,
        HttpClientRequest.get(`${repo}/commits/${sha}/statuses?per_page=100`),
        "Reading the proof status",
      ).pipe(Effect.map(({ body }) => body.find((status) => status.context === "proof")?.state));

    return {
      pullRequestHead,
      proofStatusOf,
      findProofComment,
      upsertComment,
      setStatus,
      calls: Ref.get(calls),
    };
  });
