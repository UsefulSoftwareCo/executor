import { WorkerEntrypoint } from "cloudflare:workers";
import { sendDocument } from "../../src/implementation/document-transfer.ts";
import type { DocumentSpec } from "./workerd.ts";

type Read = ((index: number) => Promise<string>) & {
  readonly dup: () => Read;
  readonly [Symbol.dispose]: () => void;
};

const encoder = new TextEncoder();

const rendered = (spec: DocumentSpec, read: Read) => {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const chunk = spec.chunks[index];
      if (chunk === undefined) return controller.close();
      await new Promise((resolve) => setTimeout(resolve, spec.chunkDelay));
      controller.enqueue(encoder.encode(`${chunk}|${await read(index)}`));
      index += 1;
    },
  });
};

const documentInit = (spec: DocumentSpec) => ({
  status: spec.status,
  statusText: "Rendered",
  headers: { "content-type": "text/html", "x-document": spec.id },
});

export class OldDashboard extends WorkerEntrypoint<unknown> {
  async render(spec: DocumentSpec, read: Read) {
    const chunks = spec.hasBody
      ? await Promise.all(spec.chunks.map(async (chunk, index) => `${chunk}|${await read(index)}`))
      : null;
    return new Response(chunks === null ? null : chunks.join(""), documentInit(spec));
  }
}

export class Dashboard extends WorkerEntrypoint<unknown> {
  render(spec: DocumentSpec, read: Read, body?: WritableStream<Uint8Array>) {
    console.log(spec.id);
    const held = read.dup();
    const response = new Response(spec.hasBody ? rendered(spec, held) : null, documentInit(spec));
    const { head, sent } = sendDocument(response, body);
    this.ctx.waitUntil(sent.finally(() => held[Symbol.dispose]()));
    return head;
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
