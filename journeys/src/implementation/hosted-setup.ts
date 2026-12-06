import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  buildSelfHostImage,
  cloudTemplateName,
  holdStarvation,
  createCloudTemplate,
  packForRegistry,
  startCloud,
  type PackedForRegistry,
} from "@executor-js/lab";
import { Effect, Exit, Scope } from "effect";
import type { TestProject } from "vitest/node";
import { hostedInstances, type HostedInstance } from "../contracts/journey.ts";
import { imageWaitFileVariable } from "../../../lab/src/contracts/images.ts";
import {
  productStartFileVariable,
  type ProductStart,
} from "../../../lab/src/contracts/product-start.ts";
import { workerDeathWatch, workerDeathsFile } from "../../../lab/src/contracts/worker-death.ts";

export interface JourneyHosted {
  readonly selfHostImage?: string;
  readonly selfHostRegistry?: PackedForRegistry;
  readonly cloud?: { readonly url: string; readonly control: string };
}

declare module "vitest" {
  export interface ProvidedContext {
    journeyHosted: JourneyHosted;
  }
}

const run = <A, E>(
  effect: Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>,
  scope: Scope.Scope,
) => Effect.runPromise(effect.pipe(Scope.provide(scope), Effect.provide(NodeServices.layer)));

export const selfHostImageTag = (product: string) =>
  `executor-lab-journeys:${createHash("sha256").update(product).digest("hex").slice(0, 12)}`;

export const journeySelfHostImageVariable = "JOURNEY_SELF_HOST_IMAGE";

const preparedSelfHostImage = (image: string) => {
  const inspected = spawnSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], {
    encoding: "utf8",
  });
  if (inspected.status !== 0 || inspected.stdout.trim() !== image)
    throw new Error(
      `${journeySelfHostImageVariable} names the self-host image ${image}, prepared once for these runs, but it is not on this machine. Runs only read that image and never build it, so something else removed or replaced it.`,
    );
  return image;
};

const wanted = (): ReadonlyArray<HostedInstance> =>
  (process.env.JOURNEY_HOSTED ?? "")
    .split(",")
    .filter((name): name is HostedInstance =>
      (hostedInstances as ReadonlyArray<string>).includes(name),
    );

const mailControl = (next: (to: string, after: number) => Promise<unknown>) =>
  new Promise<http.Server>((resolve) => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://journeys.invalid");
      const to = url.searchParams.get("to");
      const after = Number(url.searchParams.get("after") ?? "0");
      if (url.pathname !== "/mail/next" || to === null) {
        response.writeHead(404).end();
        return;
      }
      next(to, after).then(
        (mail) =>
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mail)),
        (error) => response.writeHead(500).end(String(error)),
      );
    });
    server.listen({ host: "127.0.0.1", port: 0 }, () => resolve(server));
  });

export default async function setup(project: TestProject) {
  const needs = wanted();
  const product = process.env.JOURNEY_PRODUCT ?? process.cwd();
  const logs = join(
    process.env.JOURNEY_EVIDENCE_DIR ?? product,
    process.env.JOURNEY_SIDE ?? "after",
    "hosted",
  );
  rmSync(join(logs, "cli-sign-in-cloud.txt"), { force: true });
  const deathsFile = join(logs, workerDeathsFile);
  rmSync(deathsFile, { force: true });
  const deaths = workerDeathWatch();
  let closing = false;
  const scope = Effect.runSync(Scope.make());
  const provided: {
    selfHostImage?: string;
    selfHostRegistry?: PackedForRegistry;
    cloud?: { url: string; control: string };
  } = {};
  const closers: Array<() => Promise<void>> = [];
  const started = Date.now();
  const record: {
    cloud?: NonNullable<ProductStart["cloud"]>;
    "self-host"?: NonNullable<ProductStart["self-host"]>;
  } = {};
  if (needs.includes("self-host")) {
    const prepared = process.env[journeySelfHostImageVariable];
    const built =
      prepared !== undefined && prepared !== ""
        ? { image: preparedSelfHostImage(prepared), seconds: 0 }
        : await run(
            buildSelfHostImage({
              checkout: product,
              logFile: join(logs, "self-host-image.log"),
              tag: selfHostImageTag(product),
            }),
            scope,
          );
    provided.selfHostImage = built.image;
    const waitFile = process.env[imageWaitFileVariable];
    if (waitFile !== undefined && waitFile !== "")
      writeFileSync(waitFile, `${Date.now() - started}\n`);
    const imageMs = Date.now() - started;
    provided.selfHostRegistry = await run(
      packForRegistry({
        from: join(product, "packages", "apps", "dist"),
        out: join(logs, "npm-registry"),
      }),
      scope,
    );
    record["self-host"] = { imageMs, registryMs: Date.now() - started - imageMs };
    process.stdout.write(
      prepared !== undefined && prepared !== ""
        ? `journeys: self-host image ${built.image.slice(0, 19)} prepared for these runs, read and not built.\n`
        : `journeys: self-host image ready in ${built.seconds} s.\n`,
    );
  }
  if (needs.includes("cloud")) {
    const template = process.env.JOURNEY_CLOUD_TEMPLATE ?? join(product, ".lab", cloudTemplateName);
    const templating = Date.now();
    await run(
      createCloudTemplate({
        checkout: product,
        template,
        logFile: join(logs, "cloud-template.log"),
      }),
      scope,
    );
    const templateMs = Date.now() - templating;
    const cloud = await run(
      startCloud({
        checkout: product,
        directory: join(product, ".lab", `journeys-cloud-${process.pid}`),
        logFile: join(logs, "cloud.log"),
        template,
        environment: { TEST_STAGE_AUTH_RATE_LIMIT: "false" },
        onLine: (line) =>
          Effect.sync(() => {
            if (!closing && deaths.observe(line, Date.now()))
              writeFileSync(deathsFile, `${JSON.stringify(deaths.deaths())}\n`);
          }),
      }),
      scope,
    );
    const control = await mailControl((to, after) => Effect.runPromise(cloud.mail.next(to, after)));
    const address = control.address();
    if (address === null || typeof address === "string")
      throw new Error("The Cloud mail control server has no port.");
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          control.closeAllConnections();
          control.close(() => resolve());
        }),
    );
    provided.cloud = { url: cloud.url, control: `http://127.0.0.1:${address.port}` };
    const timings = cloud.timings;
    record.cloud = {
      templateMs,
      standInsMs: timings.standInsMs,
      postgresMs: timings.postgresMs,
      prepareMs: timings.preparedMs - timings.standInsMs - timings.postgresMs,
      planMs: timings.plannedMs - timings.preparedMs,
      readyMs: timings.readyMs - timings.plannedMs,
    };
    process.stdout.write(
      `journeys: Cloud ready at ${cloud.url} in ${cloud.timings.readyMs} ms (plan ${cloud.timings.plannedMs} ms).\n`,
    );
  }
  if (needs.length > 0) {
    const startFile = process.env[productStartFileVariable];
    if (startFile !== undefined && startFile !== "")
      writeFileSync(
        startFile,
        `${JSON.stringify({ startedAt: started, readyAt: Date.now(), ...record } satisfies ProductStart)}\n`,
      );
    process.stdout.write(
      `journeys: hosted products ready in ${Math.round((Date.now() - started) / 1000)} s.\n`,
    );
    await run(holdStarvation, scope);
  }
  project.provide("journeyHosted", provided);
  return async () => {
    closing = true;
    for (const close of closers) await close();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
}
