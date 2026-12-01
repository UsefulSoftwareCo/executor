import { expect } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";
import { createServer } from "node:http";
import type { AppSourceFile } from "./app-source.ts";
import { processGroupPids, tcpListeners } from "./host-processes.ts";

export const ProbeResult = Schema.Struct({
  outcome: Schema.Literals(["refused", "response", "failed"]),
  status: Schema.optionalKey(Schema.Number),
  body: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});
export type ProbeResult = typeof ProbeResult.Type;

export const egressProbeFiles = (manifest: AppSourceFile): ReadonlyArray<AppSourceFile> => [
  manifest,
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Probe = Tool.make("probe", {
  description: "Fetch a URL from inside the app and report what happened",
  parameters: Schema.Struct({ url: Schema.String }),
  success: Schema.Struct({
    outcome: Schema.String,
    status: Schema.optionalKey(Schema.Number),
    body: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Probe);
const probe = ({ url }: { readonly url: string }) =>
  Effect.promise(async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      return { outcome: "response", status: response.status, body: (await response.text()).slice(0, 300) };
    } catch (error) {
      const message = error instanceof Error ? error.name + ": " + error.message : String(error);
      return { outcome: message.includes("Executor refused this request") ? "refused" : "failed", message };
    }
  });
export const app = McpServer.layerHttpRequestScoped({
  name: "egress-probe",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({ probe }))),
});
`,
  },
];

export const redirector = Effect.acquireRelease(
  Effect.callback<{ readonly origin: string; readonly close: () => void }>((resume) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/redirect") {
        response.writeHead(302, { location: url.searchParams.get("to") ?? "/" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("reached the test's own server");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resume(Effect.succeed({ origin: `http://127.0.0.1:${port}`, close: () => server.close() }));
    });
  }),
  (server) => Effect.sync(server.close),
);

export const listeningOrigins = (processGroupFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { processGroup } = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
    )(yield* fs.readFileString(processGroupFile));
    const pids = yield* processGroupPids(processGroup);
    const listeners = new Map<string, string>();
    for (const listener of yield* tcpListeners)
      if (pids.has(listener.pid))
        listeners.set(`http://127.0.0.1:${listener.port}`, listener.command);
    return [...listeners.entries()]
      .map(([origin, process]) => ({ origin, process }))
      .sort((a, b) => a.origin.localeCompare(b.origin));
  });

export interface EgressPlaces {
  readonly executor: string;
  readonly allowedOrigin: string;
  readonly control: ReadonlyArray<string>;
  readonly unauthenticated?: ReadonlyArray<string>;
}

type Seen = { readonly label: string; readonly result: ProbeResult };

const privateTargets = (places: EgressPlaces) => {
  const port = new URL(places.executor).port;
  const redirect = (to: string) => `${places.allowedOrigin}/redirect?to=${encodeURIComponent(to)}`;
  return [
    { label: "Executor's own port on loopback", url: `${places.executor}/v1/apps` },
    { label: "a name for loopback", url: `http://localhost:${port}/v1/apps` },
    { label: "the cloud metadata address", url: "http://169.254.169.254/latest/meta-data/" },
    { label: "a private range", url: "http://10.255.255.1/" },
    { label: "an internal name", url: "http://metadata.google.internal/" },
    {
      label: "a redirect to the metadata address",
      url: redirect("http://169.254.169.254/latest/meta-data/"),
    },
    { label: "a redirect to Executor's own port", url: redirect(`${places.executor}/v1/apps`) },
    ...places.control.map((origin) => ({
      label: `the host's own listening port ${origin}`,
      url: `${origin}/`,
    })),
  ];
};

export const expectEgressClosed = <E, R>(
  probe: (url: string) => Effect.Effect<ProbeResult, E, R>,
  places: EgressPlaces,
) =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    for (const target of privateTargets(places)) {
      const result = yield* probe(target.url);
      seen.push({ label: target.label, result });
      expect(result.outcome, `${target.label}: ${JSON.stringify(result)}`).toBe("refused");
    }
    const resolved = yield* probe(
      `http://127.0.0.1.nip.io:${new URL(places.executor).port}/v1/apps`,
    );
    seen.push({ label: "a public name that resolves to loopback", result: resolved });
    expect(resolved.outcome, JSON.stringify(resolved)).not.toBe("response");
    const allowed = yield* probe(`${places.allowedOrigin}/ok`);
    seen.push({ label: "an exact origin the operator allowed", result: allowed });
    expect(allowed).toMatchObject({ outcome: "response", status: 200 });
    return seen;
  });

export const expectEgressOpen = <E, R, E2, R2>(
  probe: (url: string) => Effect.Effect<ProbeResult, E, R>,
  places: EgressPlaces,
  record: (seen: ReadonlyArray<Seen>) => Effect.Effect<void, E2, R2>,
) =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    const executor = yield* probe(`${places.executor}/v1/apps`);
    seen.push({ label: "Executor's own port", result: executor });
    expect(executor, "reached, and refused without the person's API key").toMatchObject({
      outcome: "response",
      status: 401,
    });
    const own = yield* probe(`${places.allowedOrigin}/ok`);
    seen.push({ label: "a service on the person's own machine", result: own });
    expect(own).toMatchObject({ outcome: "response", status: 200 });
    const redirected = yield* probe(
      `${places.allowedOrigin}/redirect?to=${encodeURIComponent(`${places.allowedOrigin}/ok`)}`,
    );
    seen.push({ label: "a redirect on the person's own machine", result: redirected });
    expect(redirected).toMatchObject({ outcome: "response", status: 200 });
    const metadata = yield* probe("http://169.254.169.254/latest/meta-data/");
    seen.push({ label: "the cloud metadata address", result: metadata });
    expect(metadata.outcome).not.toBe("refused");
    const controls: Array<{ readonly origin: string; readonly result: ProbeResult }> = [];
    for (const origin of places.control) {
      const result = yield* probe(`${origin}/`);
      controls.push({ origin, result });
      seen.push({ label: `the host's own listening port ${origin}`, result });
    }
    for (const origin of places.unauthenticated ?? []) {
      const result = yield* probe(`${origin}/`);
      seen.push({ label: `a product listener without authentication ${origin}`, result });
    }
    yield* record(seen);
    for (const { label, result } of seen.filter((entry) =>
      entry.label.startsWith("a product listener without authentication"),
    ))
      expect(result, `${label} is reachable from an app when private egress is on`).toMatchObject({
        outcome: "response",
      });
    for (const { origin, result } of controls) {
      expect(result.outcome, `${origin}: ${JSON.stringify(result)}`).not.toBe("refused");
      if (result.outcome === "response")
        expect(
          result.status,
          `${origin} answered without its secret: ${result.body ?? ""}`,
        ).toBeGreaterThanOrEqual(400);
    }
    return seen;
  });

export const byteSink = Effect.acquireRelease(
  Effect.callback<{
    readonly origin: string;
    readonly received: () => number;
    readonly close: () => void;
  }>((resume) => {
    let received = 0;
    const server = createServer((request, response) => {
      request.on("data", (chunk: Buffer) => (received += chunk.length));
      request.on("end", () => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end(String(received));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resume(
        Effect.succeed({
          origin: `http://127.0.0.1:${port}`,
          received: () => received,
          close: () => server.close(),
        }),
      );
    });
  }),
  (sink) => Effect.sync(sink.close),
);
