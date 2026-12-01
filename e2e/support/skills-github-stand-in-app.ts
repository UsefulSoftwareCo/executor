const shared: Readonly<Record<string, string>> = {
  "README.md": "# Team skills\n",
  "skills/refunds/SKILL.md":
    "---\nname: refunds\ndescription: Process refunds with the billing tools\n---\n\nRead references/policy.md before a refund.\n",
  "skills/refunds/references/policy.md": "Refunds above 500 need a manager.\n",
  "skills/triage/SKILL.md":
    "---\nname: triage\ndescription: Triage a new issue\n---\n\nLabel it, then assign it.\n",
};

const privateSkill = (label: string) => ({
  [`skills/${label}-only/SKILL.md`]: `---\nname: ${label}-only\ndescription: Only ${label} can read this\n---\n\nPrivate to ${label}.\n`,
});

export const githubStandInApp = (tokens: Readonly<Record<string, string>>) => {
  const trees = Object.fromEntries(
    Object.values(tokens).map((label) => [
      label,
      Object.entries({ ...shared, ...privateSkill(label) }).map(([path, content], index) => ({
        path,
        content,
        sha: `blob-${label}-${index}`,
      })),
    ]),
  );
  return [
    {
      path: "package.json",
      content: JSON.stringify({
        name: "github-stand-in",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      }),
    },
    {
      path: "index.ts",
      content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";

export const access = Access.declare({ public: ["/repos/*", "/received"] });

const tokens: Record<string, string> = ${JSON.stringify(tokens)};
const trees: Record<string, ReadonlyArray<{ path: string; content: string; sha: string }>> = ${JSON.stringify(trees)};

const record = (path: string, label: string | null) =>
  Effect.flatMap(KeyValueStore.KeyValueStore, (store) =>
    Effect.flatMap(store.get("received"), (text) =>
      store.set("received", JSON.stringify([...(text === undefined ? [] : JSON.parse(text)), { path, label }])),
    ),
  ).pipe(Effect.orDie);

const notFound = HttpServerResponse.jsonUnsafe({ message: "Not Found" }, { status: 404 });

const github = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = new URL(request.url, "http://stand-in.internal");
  const path = url.pathname + url.search;
  const authorization = request.headers["authorization"] ?? "";
  const label = authorization.startsWith("Bearer ") ? (tokens[authorization.slice(7)] ?? null) : null;
  yield* record(path, label);
  if (label === null) return notFound;
  const commit = "commit-shared";
  if (/^\\/repos\\/acme\\/skills\\/commits\\/[^/]+$/u.test(url.pathname))
    return HttpServerResponse.text(commit, { contentType: "application/vnd.github.sha" });
  const tree = /^\\/repos\\/acme\\/skills\\/git\\/trees\\/([^/]+)$/u.exec(url.pathname);
  if (tree !== null) {
    if (tree[1] !== commit) return notFound;
    return HttpServerResponse.jsonUnsafe({
      sha: commit,
      truncated: false,
      tree: (trees[label] ?? []).map((entry) => ({
        path: entry.path,
        type: "blob",
        sha: entry.sha,
        size: new TextEncoder().encode(entry.content).byteLength,
      })),
    });
  }
  const blob = /^\\/repos\\/acme\\/skills\\/git\\/blobs\\/([^/]+)$/u.exec(url.pathname);
  const found = blob === null ? undefined : (trees[label] ?? []).find((entry) => entry.sha === blob[1]);
  return found === undefined
    ? notFound
    : HttpServerResponse.text(found.content, { contentType: "application/vnd.github.raw" });
});

export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/repos/*", github),
  HttpRouter.add(
    "GET",
    "/received",
    Effect.flatMap(KeyValueStore.KeyValueStore, (store) =>
      Effect.map(store.get("received"), (text) =>
        HttpServerResponse.jsonUnsafe(text === undefined ? [] : JSON.parse(text)),
      ),
    ).pipe(Effect.orDie),
  ),
);
`,
    },
  ];
};
