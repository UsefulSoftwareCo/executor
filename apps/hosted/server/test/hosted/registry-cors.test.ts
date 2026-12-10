import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./registry-cors.verifies.ts";

const website = "https://executor.sh";

const allowsWebsite = (headers: Readonly<Record<string, string | undefined>>) =>
  headers["access-control-allow-origin"] === "*" ||
  headers["access-control-allow-origin"] === website;

tests(declarations, {
  "public-reads-allow-other-origins": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const page = yield* host.http({ credential: "none", origin: website });
      if (hostedProduct() !== "cloud") {
        const answer = yield* page.execute(HttpClientRequest.get("/api/registry/apps"));
        expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
        return;
      }
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const release = yield* api.framework.release({ params: { organization } });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Greeter",
          files: [
            {
              path: "index.ts",
              content: `import { defineApp, router } from "apps";\nexport default defineApp({}, { tools: router({}) });\n`,
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name: `@${host.organization.slug}.executor.community/greeter`,
                type: "module",
                dependencies: { apps: release.version },
              }),
            },
          ],
        },
      });
      const params = { organization, app: app.id };
      const workspace = yield* api.appManagement.source({ params });
      yield* api.appManagement.publish({
        params,
        payload: { commit: workspace.revision.commit },
      });
      const name = `@${host.organization.slug}.executor.community/greeter`;
      const commit = workspace.revision.commit;
      const reads = [
        HttpClientRequest.get("/api/registry/apps"),
        HttpClientRequest.get("/api/registry/apps").pipe(HttpClientRequest.setUrlParams({ name })),
        HttpClientRequest.get("/api/registry/source").pipe(
          HttpClientRequest.setUrlParams({ name, commit }),
        ),
        HttpClientRequest.get("/api/registry/file").pipe(
          HttpClientRequest.setUrlParams({ name, commit, path: "index.ts" }),
        ),
      ];
      const etags = new Map<string, string>();
      for (const read of reads) {
        const answer = yield* page.execute(read);
        expect([read.url, answer.status]).toEqual([read.url, 200]);
        expect(allowsWebsite(answer.headers)).toBe(true);
        expect(answer.headers["cache-control"]).toBe("public, max-age=0, must-revalidate");
        expect((answer.headers.vary ?? "").toLowerCase()).toContain("executor-wire-revision");
        if (
          read.url.startsWith("/api/registry/source") ||
          read.url.startsWith("/api/registry/file")
        ) {
          const etag = answer.headers.etag;
          expect(etag).toBeDefined();
          if (etag !== undefined) etags.set(read.url, etag);
        }
      }
      const sourceEtag = etags.get("/api/registry/source");
      expect(sourceEtag).toBeDefined();
      const revalidated = yield* page.execute(
        HttpClientRequest.get("/api/registry/source").pipe(
          HttpClientRequest.setUrlParams({ name, commit }),
          HttpClientRequest.setHeaders({ "if-none-match": sourceEtag! }),
        ),
      );
      expect(revalidated.status).toBe(304);
      expect(allowsWebsite(revalidated.headers)).toBe(true);
      const missingIcon = yield* page.execute(
        HttpClientRequest.get("/api/registry/icon").pipe(
          HttpClientRequest.setUrlParams({ name, commit }),
        ),
      );
      expect(missingIcon.status).toBe(400);
      expect(allowsWebsite(missingIcon.headers)).toBe(true);
      expect(missingIcon.headers["cache-control"]).toBeUndefined();
      const preflight = yield* page.execute(
        HttpClientRequest.make("OPTIONS")("/api/registry/source").pipe(
          HttpClientRequest.setHeaders({
            "access-control-request-method": "GET",
            "access-control-request-headers": "executor-wire-revision",
          }),
        ),
      );
      expect(preflight.status).toBeLessThan(300);
      expect(allowsWebsite(preflight.headers)).toBe(true);
      expect(preflight.headers["access-control-allow-methods"] ?? "").toContain("GET");
      expect((preflight.headers["access-control-allow-headers"] ?? "").toLowerCase()).toContain(
        "executor-wire-revision",
      );
      expect(preflight.headers["access-control-max-age"]).toBe("86400");
      yield* api.appManagement.unpublish({ params: { organization }, payload: { package: name } });
      const withdrawn = yield* page.execute(
        HttpClientRequest.get("/api/registry/source").pipe(
          HttpClientRequest.setUrlParams({ name, commit }),
          HttpClientRequest.setHeaders({ "if-none-match": sourceEtag! }),
        ),
      );
      expect(withdrawn.status).toBe(400);
    }),
});
