import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { APP_NOT_AVAILABLE, noticeDocument } from "@executor-js/apps-host/contracts/page-notice";
import { AppId, AppSlug } from "@executor-js/sdk/core";
import { AppReturnPath } from "apps/ui/auth/contracts";
import { Effect, Option, Schema } from "effect";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppUiBaseUrl } from "../src/contracts/app-ui.ts";
import { OrganizationId, OrganizationSlug } from "../src/contracts/organization.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import { pagesOver } from "../testing/flat-app-address.ts";
import declarations from "./flat-app-address.verifies.ts";

const text = (pattern: RegExp) => Schema.String.check(Schema.isPattern(pattern));
const uuid = text(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u);
const name = text(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u);
const bases = ["https://apps.example.com", "http://localhost:5395"];
const at = (base: string) =>
  appAddresses("https://dashboard.example", AppUiBaseUrl.make(base), { flat: true });
const labelOf = (origin: string) => new URL(origin).hostname.split(".")[0] ?? "";

const smallest = "app_00000000-0000-0000-0000-000000000000";
const largest = "app_ffffffff-ffff-ffff-ffff-ffffffffffff";

const namesOneApp = (id: string, slug: string, other: string) =>
  Effect.gen(function* () {
    const app = { id: AppId.make(id), slug: AppSlug.make(slug) };
    for (const base of bases) {
      const addresses = at(base);
      const origin = yield* addresses.flatOrigin(app);
      const label = labelOf(origin);
      expect(label.length).toBeLessThanOrEqual(63);
      expect(label).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
      expect(label.startsWith("xn--")).toBe(false);
      expect(new URL(origin).host).toBe(`${label}.${new URL(base).host}`);
      const host = Option.getOrThrow(addresses.fromHost(new URL(origin).host));
      expect(host).toEqual({ find: { ids: [app.id] }, flat: label, origin });
      const renamed = yield* addresses.flatOrigin({ ...app, slug: AppSlug.make("another-name") });
      expect(Option.getOrThrow(addresses.fromHost(new URL(renamed).host)).find).toEqual(host.find);
      if (other !== id) {
        const stranger = { ...app, id: AppId.make(other) };
        expect(yield* addresses.flatOrigin(stranger)).not.toBe(origin);
      }
      expect(
        Option.isNone(
          appAddresses("https://dashboard.example", AppUiBaseUrl.make(base)).fromHost(
            new URL(origin).host,
          ),
        ),
      ).toBe(true);
    }
  });

const here = AppId.make("app_5f371fbe-b04b-4de7-a943-2ec1220da303");
const there = AppId.make("app_0d8f6c1a-6a0e-4f7b-9b1d-4a3e8c7b2f10");
const gone = AppId.make("app_77d5b0c2-3c6e-4c1f-8a59-9e0f1b2c3d4e");
const organization = OrganizationId.make("org_here");
const slug = OrganizationSlug.make("here");
const returnTo = AppReturnPath.make("/notes?view=recent");

tests(declarations, {
  "names-one-app": property({ id: uuid, other: uuid, slug: name }, ({ id, other, slug }) =>
    Effect.gen(function* () {
      yield* namesOneApp(`app_${id}`, slug, `app_${other}`);
      for (const edge of ["u", "xn", "hr", "e2e", `${"a".repeat(35)}-b`, "a".repeat(63)])
        yield* namesOneApp(`app_${id}`, edge, `app_${other}`);
      yield* namesOneApp(smallest, slug, largest);
      yield* namesOneApp(largest, slug, smallest);
      const past = `notes--${((1n << 128n) + 1n).toString(36)}`;
      for (const host of [past, "acme", "notes--short", `--${"a".repeat(25)}`, "a.b.c"])
        expect(Option.isNone(at(bases[0] ?? "").fromHost(`${host}.apps.example.com`))).toBe(true);
    }),
  ),
  "stays-on-its-origin": property(
    {},
    () =>
      Effect.gen(function* () {
        const addresses = at("https://apps.example.com");
        const app = { id: here, slug: AppSlug.make("notes") };
        const twin = { id: there, slug: AppSlug.make("notes") };
        const attempt = (origin: string) => ({
          target: { organization, slug, app: app.id, origin },
          returnTo,
        });
        const flat = yield* addresses.flatOrigin(app);
        const old = yield* addresses.origin(app, slug);
        const ada = yield* addresses.browserOrigin(app, undefined, "ada");
        const bob = yield* addresses.browserOrigin(app, undefined, "bob");
        expect(new Set([flat, old, ada, bob]).size).toBe(4);
        for (const origin of [flat, ada, bob]) expect(origin).not.toContain("here");
        const single = { isolatedUser: undefined };
        const signIn = addresses.signInRedirect;
        expect(yield* signIn(app, attempt(flat), single)).toBeUndefined();
        expect(yield* signIn(app, attempt(flat), undefined)).toBeUndefined();
        expect(yield* signIn(app, attempt(old), single)).toBeUndefined();
        expect(yield* signIn(app, attempt(ada), single)).toBe(flat + returnTo);
        expect(yield* signIn(app, attempt(flat), { isolatedUser: "bob" })).toBe(bob + returnTo);
        expect(yield* signIn(app, attempt(ada), { isolatedUser: "bob" })).toBe(bob + returnTo);
        expect(yield* signIn(app, attempt(bob), { isolatedUser: "bob" })).toBeUndefined();
        const renamed = `https://${labelOf(flat).replace("notes", "payroll")}.apps.example.com`;
        for (const [origin, browser] of [
          [yield* addresses.flatOrigin(twin), single],
          [yield* addresses.browserOrigin(twin, undefined, "bob"), { isolatedUser: "bob" }],
          [ada, undefined],
          [flat.replace("https:", "http:"), single],
          [`${flat}:8443`, single],
          ["https://elsewhere.example", single],
        ] as const)
          expect(yield* Effect.flip(signIn(app, attempt(origin), browser)), origin).toMatchObject({
            _tag: "UiForbidden",
          });
        expect(yield* signIn(app, attempt(renamed), single)).toBe(flat + returnTo);
        expect(yield* signIn(app, attempt(renamed), { isolatedUser: "bob" })).toBe(bob + returnTo);
        expect(yield* signIn(app, attempt(renamed), undefined)).toBeUndefined();
      }),
    { runs: 1 },
  ),
  "unknown-addresses-answer-alike": property(
    {},
    () =>
      Effect.gen(function* () {
        const { sql, addresses, visit } = yield* pagesOver([
          { id: here, slug: "notes", organization: "here" },
          { id: there, slug: "notes", organization: "there" },
          { id: gone, slug: "notes", organization: "gone" },
        ]);
        yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
          values ('org_gone', 'removal')`;
        const notes = (id: AppId) => addresses.flatOrigin({ id, slug: AppSlug.make("notes") });
        const real = yield* notes(here);
        const nobody = yield* notes(AppId.make("app_11111111-2222-4333-8444-555555555555"));
        for (const [body, headers] of [
          [noticeDocument(APP_NOT_AVAILABLE), {}],
          ["App unavailable.", { accept: "application/json" }],
        ] as const) {
          const invented = yield* visit(nobody, headers);
          expect(invented).toMatchObject({ status: 403, body, signIn: null });
          for (const origin of [yield* notes(gone), "https://here.apps.test"])
            expect(yield* visit(origin, headers), origin).toEqual(invented);
        }
        const old = yield* addresses.origin({ slug: AppSlug.make("notes") }, slug);
        for (const origin of [
          real,
          real.replace("notes--", "an-earlier-name--"),
          yield* notes(there),
          old,
        ]) {
          const opened = yield* visit(origin);
          expect(opened.status).toBe(302);
          expect(opened.signIn).toMatch(
            /^https:\/\/dashboard\.test\/app-auth\?request=[a-f0-9]{64}$/u,
          );
          expect(opened.cookies).toHaveLength(1);
          expect(opened.cookies[0]).toMatch(/^__Host-executor_app_attempt_/u);
          expect(opened.cookies[0]?.toLowerCase()).not.toContain("domain=");
        }
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 1 },
  ),
});
