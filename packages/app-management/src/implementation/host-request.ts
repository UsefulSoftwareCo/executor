import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Effect, Exit, Option, Redacted } from "effect";
import { AppClientError, HostRequestFailed, ToolsSignInRequired } from "../client-error.ts";
import type { ToolsTarget } from "./hosts.ts";
import { parseUrl } from "@executor-js/utils/url";

export const authorizedFetch =
  <E>(target: ToolsTarget<E>, failures: Array<unknown>): FetchLike =>
  async (input, init) => {
    const send = async () => {
      const token = await Effect.runPromiseExit(target.token);
      if (Exit.isFailure(token)) {
        failures.push(Option.getOrUndefined(Exit.findErrorOption(token)));
        throw new Error("The credential for this request could not be resolved.");
      }
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(target.headers(input))) headers.set(name, value);
      headers.set("authorization", `Bearer ${Redacted.value(token.value)}`);
      return fetch(input, { ...init, headers, redirect: "error" });
    };
    const refresh = target.refresh;
    if (refresh === undefined) return send();
    const replayable =
      init?.body === undefined || init.body === null || typeof init.body === "string";
    let first: Response;
    try {
      first = await send();
    } catch (error) {
      await Effect.runPromise(refresh);
      if (replayable && connectionRefused(error)) return send();
      throw error;
    }
    if (first.status !== 401) return first;
    await Effect.runPromise(refresh);
    if (!replayable) return first;
    await first.body?.cancel();
    return send();
  };

const refusedCode = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ECONNREFUSED";
const connectionRefused = (error: unknown) =>
  refusedCode(error) || (error instanceof Error && refusedCode(error.cause));

export const mcpPath = (target: Pick<ToolsTarget, "url">) =>
  parseUrl(target.url)?.pathname ?? "/mcp";

export const refusedRequest = <E>(
  target: ToolsTarget<E>,
  failures: ReadonlyArray<unknown>,
  reported: { readonly status: number | undefined; readonly unreadable: boolean },
) => {
  const credential = failures.find((failure) => failure !== undefined);
  if (credential !== undefined) return credential;
  const { status, unreadable } = reported;
  if (status !== undefined && status > 0) {
    if (status === 401)
      return new ToolsSignInRequired({ host: target.host, profile: target.profile });
    if (status === 403) return new AppClientError({ reason: "forbidden" });
    return new HostRequestFailed({
      reason: "status",
      method: "POST",
      path: mcpPath(target),
      status,
    });
  }
  return unreadable
    ? new HostRequestFailed({ reason: "response", method: "POST", path: mcpPath(target) })
    : undefined;
};

export const unansweredRequest = <E>(target: ToolsTarget<E>) =>
  new HostRequestFailed({ reason: "network", method: "POST", path: mcpPath(target) });
