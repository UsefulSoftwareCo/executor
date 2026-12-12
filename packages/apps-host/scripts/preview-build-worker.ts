import { InMemoryFileSystem } from "@cloudflare/worker-bundler";
import type { PageVendorSet } from "../src/worker/page-built-in.ts";
import { buildPreview } from "../src/worker/preview-build.ts";

interface BuildRequest {
  readonly files: Readonly<Record<string, string>>;
  readonly input: Readonly<Record<string, string>>;
  readonly vendor: PageVendorSet;
  readonly chunks: string;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const body = (await request.json()) as BuildRequest;
    try {
      const built = await buildPreview(new InMemoryFileSystem(body.input), body.files, {
        vendor: body.vendor,
        readChunk: async (path) => {
          const answer = await fetch(`${body.chunks}${path}`);
          if (!answer.ok) throw new Error(`${path} is not in the page vendor set`);
          return answer.text();
        },
      });
      return Response.json({ ok: true, built });
    } catch (error) {
      return Response.json({
        ok: false,
        message: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
    }
  },
};
