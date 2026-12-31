import { expect, it } from "@effect/vitest";
import { McpServer as AppServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http";

const pixel = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const Refunds = McpServer.skill({
  uri: "skill://billing/refunds/SKILL.md",
  files: {
    "SKILL.md":
      "---\nname: refunds\ndescription: Process refunds with the billing tools\nlicense: MIT\n---\n\nRead references/policy.md first.\n",
    "references/policy.md": "Refunds above 500 need a manager.\n",
    "assets/mark.png": { content: pixel, mimeType: "image/png" },
  },
});

const Brand = McpServer.skill({
  uri: "skill://brand/SKILL.md",
  files: { "SKILL.md": "---\nname: brand\ndescription: The brand's voice\n---\n\nBe brief.\n" },
});

/** A real Effect MCP server serving `skills` (by default two) over `protocol`, reached in process. */
const upstream = (
  protocol: typeof McpProtocol.v2026_07_28 | typeof McpProtocol.v2025_11_25,
  skills: ReadonlyArray<typeof Brand> = [Refunds, Brand],
) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        Layer.mergeAll(...(skills as [typeof Brand, ...Array<typeof Brand>])).pipe(
          Layer.provide(
            McpServer.layerHttp({
              name: "skilled-remote",
              version: "1.0.0",
              path: "/mcp",
              protocols: [protocol],
            }),
          ),
        ),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(dispose),
  ).pipe(
    Effect.map(({ handler }) =>
      HttpClient.make((request, url) =>
        Effect.promise(async () =>
          HttpClientResponse.fromWeb(
            request,
            await handler(
              new Request(url.toString(), {
                method: request.method,
                headers: request.headers,
                ...(request.body._tag === "Uint8Array"
                  ? { body: new Uint8Array(request.body.body) }
                  : {}),
              }),
            ),
          ),
        ),
      ),
    ),
  );

const server = AppServer.layerHttpRequestScoped({
  name: "remote-skills",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

/** The same client, noting how many skill file reads are in flight at once. */
const counting = (http: HttpClient.HttpClient) => {
  const reads = { inFlight: 0, peak: 0 };
  return {
    reads,
    http: HttpClient.make((request) =>
      Effect.suspend(() => {
        const message =
          request.body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(request.body.body)) as { method?: string })
            : {};
        if (message.method !== "resources/read") return http.execute(request);
        reads.inFlight += 1;
        reads.peak = Math.max(reads.peak, reads.inFlight);
        return http
          .execute(request)
          .pipe(Effect.ensuring(Effect.sync(() => void (reads.inFlight -= 1))));
      }),
    ),
  };
};

const twoParts = Layer.mergeAll(
  RemoteMcp.proxy({ url: "https://acme.example.test/mcp", prefix: "Acme_Billing" }),
  RemoteMcp.proxy({ url: "https://other.example.test/mcp", prefix: "other" }),
).pipe(Layer.provide(server));

const unprefixed = RemoteMcp.proxy({ url: "https://acme.example.test/mcp" }).pipe(
  Layer.provide(server),
);

for (const protocol of [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25]) {
  it.effect(
    `a remote's skills over ${protocol.protocolVersion} are served under each part's namespace, two parts with one skill name staying apart, every file read as the remote serves it`,
    () =>
      Effect.gen(function* () {
        const http = yield* upstream(protocol);
        const test = yield* Testing.make(twoParts, { http, print: "none" });
        const skills = yield* test.listSkills({ as: "u1" });
        expect(skills.map((skill) => skill.uri).sort()).toEqual([
          "skill://acme-billing-brand/SKILL.md",
          "skill://billing/acme-billing-refunds/SKILL.md",
          "skill://billing/other-refunds/SKILL.md",
          "skill://other-brand/SKILL.md",
        ]);
        const refunds = skills.find(
          (skill) => skill.uri === "skill://billing/acme-billing-refunds/SKILL.md",
        );
        expect(refunds?.frontmatter).toEqual({
          name: "acme-billing-refunds",
          description: "Process refunds with the billing tools",
          license: "MIT",
        });
        expect(refunds?.files.map((file) => file.uri).sort()).toEqual([
          "skill://billing/acme-billing-refunds/SKILL.md",
          "skill://billing/acme-billing-refunds/assets/mark.png",
          "skill://billing/acme-billing-refunds/references/policy.md",
        ]);
        const skillFile = yield* test.readSkill("skill://billing/other-refunds/SKILL.md", {
          as: "u1",
        });
        expect(skillFile.text).toBe(
          "---\nname: other-refunds\ndescription: Process refunds with the billing tools\nlicense: MIT\n---\n\nRead references/policy.md first.\n",
        );
        const policy = yield* test.readSkill(
          "skill://billing/acme-billing-refunds/references/policy.md",
          { as: "u1" },
        );
        expect(policy.text).toBe("Refunds above 500 need a manager.\n");
        const mark = yield* test.readSkill("skill://billing/acme-billing-refunds/assets/mark.png", {
          as: "u1",
        });
        expect(mark.mimeType).toBe("image/png");
        expect(mark.bytes).toEqual(pixel);
      }).pipe(Effect.scoped),
  );
}

it.effect(
  "a part without a prefix serves the remote's skills under their own names and URIs, byte for byte",
  () =>
    Effect.gen(function* () {
      const http = yield* upstream(McpProtocol.v2026_07_28);
      const test = yield* Testing.make(unprefixed, { http, print: "none" });
      const skills = yield* test.listSkills({ as: "u1" });
      expect(skills.map((skill) => [skill.uri, skill.frontmatter["name"]]).sort()).toEqual([
        ["skill://billing/refunds/SKILL.md", "refunds"],
        ["skill://brand/SKILL.md", "brand"],
      ]);
      const brand = yield* test.readSkill("skill://brand/SKILL.md", { as: "u1" });
      expect(brand.text).toBe(
        "---\nname: brand\ndescription: The brand's voice\n---\n\nBe brief.\n",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "a skill's files are read from the remote a few at once, not one after another, and served as before",
  () =>
    Effect.gen(function* () {
      const { http, reads } = counting(yield* upstream(McpProtocol.v2026_07_28));
      const test = yield* Testing.make(unprefixed, { http, print: "none" });
      const skills = yield* test.listSkills({ as: "u1" });
      expect(skills.map((skill) => skill.uri).sort()).toEqual([
        "skill://billing/refunds/SKILL.md",
        "skill://brand/SKILL.md",
      ]);
      expect(reads.peak, "more than one file read runs at a time").toBeGreaterThan(1);
      expect(reads.inFlight, "every read has finished").toBe(0);
    }).pipe(Effect.scoped),
);

it.effect(
  "a remote with many skills has several read together, with no more reads at once than for one skill",
  () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 12 }, (_, index) =>
        McpServer.skill({
          uri: `skill://guide-${index}/SKILL.md`,
          files: {
            "SKILL.md": `---\nname: guide-${index}\ndescription: Guide ${index}\n---\n\nStep ${index}.\n`,
            "references/first.md": `First ${index}`,
            "references/second.md": `Second ${index}`,
          },
        }),
      );
      const { http, reads } = counting(yield* upstream(McpProtocol.v2026_07_28, many));
      const test = yield* Testing.make(unprefixed, { http, print: "none" });
      const skills = yield* test.listSkills({ as: "u1" });
      expect(skills).toHaveLength(12);
      expect(reads.peak, "reads of different skills overlap").toBeGreaterThan(3);
      expect(reads.peak, "together they read no more at once than one skill").toBeLessThanOrEqual(
        6,
      );
      expect(reads.inFlight, "every read has finished").toBe(0);
    }).pipe(Effect.scoped),
);

it.effect("a read of a URI no skill of the part holds reads nothing from the remote", () =>
  Effect.gen(function* () {
    const http = yield* upstream(McpProtocol.v2026_07_28);
    const test = yield* Testing.make(twoParts, { http, print: "none" });
    const missing = yield* Effect.exit(
      test.readSkill("skill://billing/acme-billing-absent/SKILL.md", { as: "u1" }),
    );
    expect(missing._tag).toBe("Failure");
    const foreign = yield* Effect.exit(
      test.readSkill("skill://billing/refunds/SKILL.md", { as: "u1" }),
    );
    expect(foreign._tag).toBe("Failure");
  }).pipe(Effect.scoped),
);
