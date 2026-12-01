import { DurableObject } from "cloudflare:workers";
import type { DurableObjectNamespace, WorkerLoader } from "@cloudflare/workers-types";
import { Records } from "../src/worker/records.ts";
import { readOnlyQuery } from "../../apps-next/src/internal/query.ts";
import type { QueryRequest } from "../../apps-next/src/contract.ts";

interface Env {
  readonly HARNESS: DurableObjectNamespace;
  readonly LOADER: WorkerLoader;
  readonly FACET_CODE: string;
}

export class Harness extends DurableObject<Env> {
  #maxBytes: number | undefined;
  #measuresUsage = false;

  #records(now: number | undefined) {
    return new Records(this.ctx.storage, {
      ...(now === undefined ? {} : { now: () => now }),
      ...(this.#maxBytes === undefined ? {} : { maxBytes: this.#maxBytes }),
      measuresUsage: this.#measuresUsage,
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/size")
        return Response.json({ bytes: this.ctx.storage.sql.databaseSize });
      const body = (await request.json()) as {
        readonly method?: string;
        readonly args?: ReadonlyArray<unknown>;
        readonly now?: number;
        readonly maxBytes?: number;
        readonly measuresUsage?: boolean;
        readonly setup?: ReadonlyArray<string>;
        readonly query?: QueryRequest;
      };
      if (body.maxBytes !== undefined) this.#maxBytes = body.maxBytes;
      if (body.measuresUsage !== undefined) this.#measuresUsage = body.measuresUsage;
      if (url.pathname === "/records") {
        const records = this.#records(body.now) as unknown as Record<
          string,
          (...args: Array<unknown>) => unknown
        >;
        const method = body.method === undefined ? undefined : records[body.method];
        if (typeof method !== "function")
          return new Response(`no method ${body.method}`, { status: 400 });
        const value = method.apply(records, [...(body.args ?? [])]);
        return Response.json({ value: value ?? null });
      }
      if (url.pathname === "/host-sql") {
        for (const statement of body.setup ?? []) this.ctx.storage.sql.exec(statement);
        return Response.json({
          value: readOnlyQuery(this.ctx.storage, body.query as QueryRequest),
        });
      }
      if (url.pathname === "/facet") {
        const worker = this.env.LOADER.get("records-facet", async () => ({
          compatibilityDate: "2026-07-30",
          mainModule: "facet.js",
          modules: { "facet.js": this.env.FACET_CODE },
        }));
        const facet = this.ctx.facets.get("app", () => ({
          class: worker.getDurableObjectClass("Facet"),
        })) as unknown as {
          run(setup: ReadonlyArray<string>, query: QueryRequest): Promise<unknown>;
        };
        return Response.json({
          value: await facet.run(body.setup ?? [], body.query as QueryRequest),
        });
      }
      return new Response("not found", { status: 404 });
    } catch (cause) {
      return Response.json(
        { thrown: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause) },
        { status: 500 },
      );
    }
  }
}

export default {
  fetch(request: Request, env: Env) {
    const name = new URL(request.url).searchParams.get("object") ?? "records";
    return env.HARNESS.get(env.HARNESS.idFromName(name)).fetch(
      request as never,
    ) as unknown as Promise<Response>;
  },
};
