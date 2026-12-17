import { Effect } from "effect";
import type { DocumentHead } from "../contracts/dashboard.ts";

// A Response or stream returned from a Worker RPC method keeps the callee's RPC session open until
// the caller reads to EOF, and workerd reports the idle callee as hung (cloudflare/workerd#8674).
// The Dashboard instead returns plain head data and writes the body into a stream the Api passes
// in, so the body is pumped under the Dashboard's own pending work.
// Retire both Response branches once neither Worker can serve or roll back to a pre-stream build.
export const sendDocument = (response: Response, body?: WritableStream<Uint8Array>) => {
  if (body === undefined) {
    if (response.body === null) return { head: response, sent: Promise.resolve() };
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    return { head: new Response(readable, response), sent: response.body.pipeTo(writable) };
  }
  return {
    head: {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
      hasBody: response.body !== null,
    } satisfies DocumentHead,
    sent: response.body === null ? body.close() : response.body.pipeTo(body),
  };
};

export const receiveDocument = <E, R>(
  render: (body: WritableStream<Uint8Array>) => Effect.Effect<DocumentHead | Response, E, R>,
) =>
  Effect.gen(function* () {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const head = yield* render(writable);
    if (head instanceof Response) return head;
    return new Response(head.hasBody ? readable : null, {
      status: head.status,
      statusText: head.statusText,
      headers: head.headers.map(([name, value]): [string, string] => [name, value]),
    });
  });
