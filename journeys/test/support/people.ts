import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { CDPSession, Page } from "playwright";
import type { HostedVisitor } from "../../src/implementation/harness.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

const codeIn = (text: string) => /\b(\d{6})\b/u.exec(text)?.[1];

const signInCode = (
  person: HostedVisitor,
  after: number,
): Effect.Effect<string, JourneyStepFailed> =>
  person.nextMail(after).pipe(
    Effect.flatMap((mail) => {
      const code = /code/iu.test(mail.subject)
        ? codeIn(`${mail.text ?? ""}\n${mail.html ?? ""}`)
        : undefined;
      return code === undefined ? signInCode(person, after + 1) : Effect.succeed(code);
    }),
  );

export const signInInBrowser = (
  web: Web,
  person: HostedVisitor,
  mailsBefore: number,
  landing: string,
) =>
  person.product === "self-host"
    ? Effect.gen(function* () {
        yield* web.act("open the sign-in page for the page to land on", (page) =>
          page.goto(`${person.url}/login?redirect=${encodeURIComponent(landing)}`),
        );
        yield* web.act("sign in with the email and password", async (page) => {
          await page.getByRole("textbox", { name: "Email" }).fill(person.email);
          await page.getByLabel("Password").fill(Redacted.value(person.password));
          await page.getByRole("button", { name: "Sign in" }).click();
          await page.getByRole("button", { name: "Sign in" }).waitFor({ state: "detached" });
        });
      })
    : Effect.gen(function* () {
        yield* web.act("open the sign-in page for the page to land on", (page) =>
          page.goto(`${person.url}/login?redirect=${encodeURIComponent(landing)}`),
        );
        yield* web.act("ask for a sign-in code", async (page) => {
          await page.getByRole("textbox", { name: "Email" }).fill(person.email);
          await page.getByRole("button", { name: "Continue", exact: true }).click();
          await page.getByRole("textbox", { name: "Sign-in code" }).waitFor();
        });
        const code = yield* signInCode(person, mailsBefore);
        yield* web.act("enter the emailed code", async (page) => {
          await page.getByRole("textbox", { name: "Sign-in code" }).fill(code);
          await page.getByRole("button", { name: "Sign in", exact: true }).click();
          await page
            .getByRole("button", { name: "Sign in", exact: true })
            .waitFor({ state: "detached" });
        });
      });

const cookieHeader = (person: HostedVisitor) =>
  person.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");

export const sessionUser = (person: HostedVisitor) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${person.url}/api/auth/get-session`).pipe(
        HttpClientRequest.setHeaders({ cookie: cookieHeader(person), origin: person.url }),
      ),
    );
    return yield* response.text;
  }).pipe(Effect.orDie);

export const approveDevice = (person: HostedVisitor, link: string) =>
  Effect.gen(function* () {
    const userCode = new URL(link).searchParams.get("user_code") ?? "";
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`${person.url}/api/auth/device/decide`).pipe(
        HttpClientRequest.setHeaders({
          cookie: cookieHeader(person),
          origin: person.url,
          "x-executor-organization": person.organization?.id ?? "",
        }),
        HttpClientRequest.bodyJsonUnsafe({ user_code: userCode, accept: true }),
      ),
    );
    return response.status === 200 ? yield* response.text : `HTTP ${response.status}`;
  }).pipe(Effect.orDie);

export const tokenStatus = (person: HostedVisitor, token: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${person.url}/api/context`).pipe(
        HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
      ),
    );
    return response.status;
  }).pipe(Effect.orDie);

export const personToken = (person: HostedVisitor) =>
  person.apiKey === undefined ? "" : Redacted.value(person.apiKey);

export const organizationAccess = (person: HostedVisitor) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(
        `${person.url}/api/organizations/${person.organization?.id ?? ""}/access`,
      ).pipe(HttpClientRequest.setHeaders({ cookie: cookieHeader(person), origin: person.url })),
    );
    return response.status;
  }).pipe(Effect.orDie);

export const signUpInBrowser = (web: Web, person: HostedVisitor) =>
  Effect.gen(function* () {
    yield* web.act("open the sign-in page", (page) => page.goto(`${person.url}/login`));
    yield* web.act("ask for a sign-in code", async (page) => {
      await page.getByRole("textbox", { name: "Email" }).fill(person.email);
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByRole("textbox", { name: "Sign-in code" }).waitFor();
    });
    const code = yield* signInCode(person, 0);
    yield* web.act("enter the emailed code", async (page) => {
      await page.getByRole("textbox", { name: "Sign-in code" }).fill(code);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page
        .getByRole("button", { name: "Not now" })
        .or(page.getByText("Create your team"))
        .first()
        .waitFor();
    });
  });

export interface PasskeyDevice {
  readonly session: CDPSession;
  readonly authenticatorId: string;
}

export const virtualAuthenticator = (web: Web, finishes: boolean) =>
  Effect.gen(function* () {
    let device: PasskeyDevice | undefined;
    yield* web.act(
      finishes
        ? "give the browser a device that saves passkeys"
        : "give the browser a device that cannot verify the person",
      async (page) => {
        const session = await page.context().newCDPSession(page);
        await session.send("WebAuthn.enable");
        const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
          options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: finishes,
            automaticPresenceSimulation: true,
          },
        });
        device = { session, authenticatorId };
      },
    );
    if (device === undefined) return yield* Effect.die(new Error("no virtual authenticator"));
    return device;
  });

// external: Playwright's CDP types lack the `userName` Chromium reports for each credential.
const SavedPasskeys = Schema.Array(Schema.Struct({ userName: Schema.String }));

export const savedPasskeyUserNames = (web: Web, device: PasskeyDevice) =>
  Effect.gen(function* () {
    let names: ReadonlyArray<string> = [];
    yield* web.act("read the passkeys the device saved", async () => {
      const { credentials } = await device.session.send("WebAuthn.getCredentials", {
        authenticatorId: device.authenticatorId,
      });
      names = Schema.decodeUnknownSync(SavedPasskeys)(credentials).map((key) => key.userName);
    });
    return names;
  });

const asPerson = (
  person: HostedVisitor,
  path: string,
  body: unknown,
  method: "POST" | "PUT" | "DELETE" = "POST",
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const headers = { cookie: cookieHeader(person), origin: person.url };
    const response = yield* client.execute(
      method === "POST"
        ? HttpClientRequest.post(`${person.url}${path}`).pipe(
            HttpClientRequest.setHeaders(headers),
            HttpClientRequest.bodyJsonUnsafe(body),
          )
        : (method === "PUT" ? HttpClientRequest.put : HttpClientRequest.delete)(
            `${person.url}${path}`,
          ).pipe(HttpClientRequest.setHeaders(headers)),
    );
    if (response.status !== 200)
      return yield* Effect.die(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
  }).pipe(Effect.orDie);

export const removeFromOrganization = (admin: HostedVisitor, email: string) =>
  asPerson(admin, "/api/auth/organization/remove-member", {
    organizationId: admin.organization?.id,
    memberIdOrEmail: email,
  });

export const createOrganization = (person: HostedVisitor, name: string, slug: string) =>
  asPerson(person, "/api/auth/organization/create", {
    name,
    slug,
    keepCurrentActiveOrganization: true,
  });

export const setOrganizationArchived = (person: HostedVisitor, archived: boolean) =>
  asPerson(
    person,
    `/api/organizations/${person.organization?.id ?? ""}/archive`,
    undefined,
    archived ? "PUT" : "DELETE",
  );
