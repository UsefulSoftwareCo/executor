/** Narrow constructors provided by workerd; app modules never load these in Node. */
declare module "cloudflare:workers" {
  export abstract class WorkerEntrypoint<Env> {
    protected readonly ctx: import("@cloudflare/workers-types").ExecutionContext;
    protected readonly env: Env;
    constructor(ctx: import("@cloudflare/workers-types").ExecutionContext, env: Env);
  }
  export abstract class DurableObject<Env> {
    protected readonly ctx: import("@cloudflare/workers-types").DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: import("@cloudflare/workers-types").DurableObjectState, env: Env);
  }
  /** A class whose instances cross Workers RPC by reference: the receiver gets a stub that calls back. */
  export abstract class RpcTarget {}
  export abstract class WorkflowEntrypoint<Env, Payload> {
    protected readonly ctx: import("@cloudflare/workers-types").ExecutionContext;
    protected readonly env: Env;
    constructor(ctx: import("@cloudflare/workers-types").ExecutionContext, env: Env);
    abstract run(event: Readonly<{ payload: Payload }>, step: unknown): Promise<unknown>;
  }
  /** Keep the current Worker or Durable Object invocation alive until the promise settles. */
  export function waitUntil(promise: Promise<unknown>): void;
}
