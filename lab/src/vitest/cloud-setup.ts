import http from "node:http";

import { join, resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Exit, Scope } from "effect";
import type { TestProject } from "vitest/node";
import { cloudTemplateName, createCloudTemplate, startCloud } from "../implementation/cloud.ts";
import { repositoryRoot } from "../implementation/call-site.ts";
import { resultsDirectory } from "../contracts/run.ts";

const run = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

const lab = join(repositoryRoot, ".lab");
const template = join(lab, cloudTemplateName);
const logs = resolve(repositoryRoot, resultsDirectory, "hosted");

export const prepareCloudTemplate = async () => {
  await run(
    createCloudTemplate({
      checkout: repositoryRoot,
      template,
      logFile: join(logs, "cloud-template.log"),
    }),
  );
};

export default async function setup(project: TestProject) {
  await prepareCloudTemplate();
  const scope = Effect.runSync(Scope.make());
  const cloud = await run(
    startCloud({
      checkout: repositoryRoot,
      directory: join(lab, `cloud-${process.pid}`),
      logFile: join(logs, "cloud.log"),
      template,
    }).pipe(Scope.provide(scope)),
  );
  const control = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://lab.invalid");
    const to = url.searchParams.get("to");
    const after = Number(url.searchParams.get("after") ?? "0");
    if (url.pathname !== "/mail/next" || to === null) {
      response.writeHead(404).end();
      return;
    }
    Effect.runPromise(cloud.mail.next(to, after)).then(
      (mail) =>
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mail)),
      (error) => response.writeHead(500).end(String(error)),
    );
  });
  await new Promise<void>((resolve) => control.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const address = control.address();
  if (address === null || typeof address === "string")
    throw new Error("The mail control server has no port.");
  process.stdout.write(
    `lab: Cloud ready at ${cloud.url} in ${cloud.timings.readyMs} ms (plan ${cloud.timings.plannedMs} ms).\n`,
  );
  project.provide("labHosted", {
    product: "cloud",
    url: cloud.url,
    control: `http://127.0.0.1:${address.port}`,
  });
  return async () => {
    control.closeAllConnections();
    await new Promise<void>((resolve) => control.close(() => resolve()));
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
}
