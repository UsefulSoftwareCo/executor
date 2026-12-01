import { Context } from "effect";
import type { HostCapabilities } from "../contract.ts";

/**
 * The loaded app's link to its host. A `Context.Reference`, so author code
 * that reads it (the app's address, accounts) carries no extra requirement.
 * Outside Executor (a plain test), `capabilities` is undefined.
 */
export interface HostContext {
  readonly capabilities: HostCapabilities | undefined;
  readonly appId: string;
  readonly appUrl: string;
}

/** The host's id for the call the app is running in when the host itself made it (a hook, a check). */
export const HostInvocation = Context.Reference<string | null>("apps/internal/HostInvocation", {
  defaultValue: () => null,
});

export const Host = Context.Reference<HostContext>("apps/internal/Host", {
  defaultValue: () => ({ capabilities: undefined, appId: "local", appUrl: "http://localhost" }),
});
