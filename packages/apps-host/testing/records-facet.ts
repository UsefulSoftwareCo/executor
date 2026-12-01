import { DurableObject } from "cloudflare:workers";
import { readOnlyQuery } from "../../apps-next/src/internal/query.ts";
import type { QueryRequest } from "../../apps-next/src/contract.ts";

export class Facet extends DurableObject<unknown> {
  run(setup: ReadonlyArray<string>, query: QueryRequest) {
    for (const statement of setup) this.ctx.storage.sql.exec(statement);
    return readOnlyQuery(this.ctx.storage, query);
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
