import { Effect } from "effect";
import { receiveDocument } from "../../src/implementation/document-transfer.ts";
import type { DocumentHead } from "../../src/contracts/dashboard.ts";
import type { DocumentSpec } from "./workerd.ts";

type Read = (index: number) => Promise<string>;

interface Env {
  readonly OLD_DASHBOARD: {
    readonly render: (spec: DocumentSpec, read: Read) => Promise<Response>;
  };
  readonly DASHBOARD: {
    readonly render: (
      spec: DocumentSpec,
      read: Read,
      body?: WritableStream<Uint8Array>,
    ) => Promise<DocumentHead | Response>;
  };
}

const readLate = (body: ReadableStream<Uint8Array>, delay: number) => {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const chunk = await reader.read();
      if (chunk.done) return controller.close();
      controller.enqueue(chunk.value);
      await new Promise((resolve) => setTimeout(resolve, delay));
    },
  });
};

export default {
  fetch: async (request: Request, env: Env) => {
    const encoded = new URL(request.url).searchParams.get("spec");
    if (encoded === null) return new Response(null, { status: 400 });
    const spec = JSON.parse(encoded) as DocumentSpec;
    const read: Read = async (index) => `${spec.id}:${index}`;
    const dashboard = spec.pairing === "old-dashboard" ? env.OLD_DASHBOARD : env.DASHBOARD;
    const response =
      spec.pairing === "old-api"
        ? await env.DASHBOARD.render(spec, read)
        : await Effect.runPromise(
            receiveDocument((body) => Effect.promise(() => dashboard.render(spec, read, body))),
          );
    if (!(response instanceof Response)) throw new Error("Expected a document Response");
    response.headers.set("x-rendered-status", response.statusText);
    response.headers.set("x-rendered-body", String(response.body !== null));
    return new Response(
      response.body === null ? null : readLate(response.body, spec.readDelay),
      response,
    );
  },
};
