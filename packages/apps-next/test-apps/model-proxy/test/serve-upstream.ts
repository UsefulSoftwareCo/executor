const port = Number(process.env["UPSTREAM_PORT"] ?? 47_401);
const limited = new Set((process.env["LIMITED_KEYS"] ?? "").split(",").filter(Boolean));

interface Use {
  readonly at: number;
  readonly key: string;
  readonly path: string;
  readonly status: number;
  readonly bytes: number;
  readonly firstByteAt: number | null;
  readonly endedAt: number | null;
}

const ledger: Array<Use> = [];
const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const slow = (
  chunks: number,
  everyMs: number,
  entry: { firstByteAt: number | null; endedAt: number | null },
) =>
  new ReadableStream<Uint8Array>({
    async pull(controller) {
      const sent = (controller as unknown as { sent?: number }).sent ?? 0;
      if (sent >= chunks) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        entry.endedAt = Date.now();
        controller.close();
        return;
      }
      if (sent > 0) await sleep(everyMs);
      if (entry.firstByteAt === null) entry.firstByteAt = Date.now();
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `${sent} ` } }], sent: sent, at: Date.now() })}\n\n`,
        ),
      );
      (controller as unknown as { sent?: number }).sent = sent + 1;
    },
  });

const server = (
  globalThis as unknown as {
    readonly Bun: {
      readonly serve: (options: unknown) => { readonly upgrade: (request: Request) => boolean };
    };
  }
).Bun.serve({
  hostname: "127.0.0.1",
  port,
  maxRequestBodySize: 1024 * 1024 * 1024,
  async fetch(request: Request, bun: { readonly upgrade: (request: Request) => boolean }) {
    const url = new URL(request.url);
    if (url.pathname === "/_ledger") return Response.json(ledger);
    if (url.pathname === "/v1/realtime-echo") {
      if (bun.upgrade(request)) return undefined;
      return new Response("websocket expected", { status: 426 });
    }
    const key = (request.headers.get("authorization") ?? "").replace(/^Bearer /u, "");
    let bytes = 0;
    let model = "";
    if (request.body !== null) {
      const reader = request.body.getReader();
      let head = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (head.length < 200) head += new TextDecoder().decode(value.slice(0, 200));
      }
      model = /"model"\s*:\s*"([^"]+)"/u.exec(head)?.[1] ?? "";
    }
    const entry = {
      at: Date.now(),
      key,
      path: url.pathname,
      status: 200,
      bytes,
      firstByteAt: null as number | null,
      endedAt: null as number | null,
    };
    if (limited.has(key)) {
      ledger.push({ ...entry, status: 429 });
      return Response.json(
        { error: { message: "Rate limit reached", type: "requests", code: "rate_limit_exceeded" } },
        { status: 429, headers: { "retry-after": "20" } },
      );
    }
    ledger.push(entry);
    const slowModel = /^slow-(\d+)x(\d+)$/u.exec(model);
    const [chunks, everyMs] =
      slowModel === null ? [3, 10] : [Number(slowModel[1]), Number(slowModel[2])];
    return new Response(slow(chunks, everyMs, entry), {
      headers: { "content-type": "text/event-stream" },
    });
  },
  websocket: {
    message(socket: { send: (data: string) => void }, message: string) {
      socket.send(`echo ${message} at ${Date.now()}`);
    },
  },
});
void server;
console.log(`upstream on http://127.0.0.1:${port}`);
