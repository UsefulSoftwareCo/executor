import { betterAuth } from "better-auth";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { sharedWhenReady } from "../../src/implementation/shared-when-ready.ts";

const db = new Kysely<unknown>({
  dialect: {
    createDriver: () => new DummyDriver(),
    createAdapter: () => new PostgresAdapter(),
    createIntrospector: (live) => new PostgresIntrospector(live),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});
const auth = sharedWhenReady(
  (secret: string) =>
    betterAuth({
      secret,
      baseURL: "http://localhost",
      database: { db, type: "postgres" },
      advanced: { database: { validateSchema: false } },
      logger: { disabled: true },
    }),
  (made) => made.$context,
);
const started = () => auth("a-secret-only-this-test-uses-0123456789");

export default {
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/starts") {
      void started();
      return new Response("started");
    }
    try {
      return Response.json(await (await started()).api.ok());
    } catch (error) {
      return new Response(String(error), { status: 500 });
    }
  },
};
