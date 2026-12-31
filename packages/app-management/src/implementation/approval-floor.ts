import type { ApprovalMode, McpWhoami } from "@executor-js/mcp-auth/grants";
import { Effect, Schema } from "effect";
import { ApprovalsTooLoose, ToolsSignInRequired } from "../client-error.ts";
import type { ApprovalFloor } from "./executor-1-flags.ts";
import type { ToolsTarget } from "./hosts.ts";
import { whoami } from "./tools-client.ts";

const strictness = {
  automatic: 0,
  native: 1,
  model: 2,
  browser: 3,
} as const satisfies Record<ApprovalMode, number>;

const names = {
  automatic: "Automatic",
  native: "In your client",
  model: "Through your agent",
  browser: "In your browser",
} as const satisfies Record<ApprovalMode, string>;

const asks = ({ mode }: McpWhoami, floor: ApprovalMode) => strictness[mode] >= strictness[floor];

export const withApprovalFloor = <E>(
  target: ToolsTarget<E>,
  { flags, mode: floor }: ApprovalFloor,
) =>
  Effect.gen(function* () {
    const identified = (url: string) => {
      const once = Effect.gen(function* () {
        const token = yield* target.token;
        const identity = yield* whoami({ ...target, url, token: Effect.succeed(token) }).pipe(
          Effect.catchTag(
            "WhoamiUnavailable",
            () =>
              new ApprovalsTooLoose({
                message: `This entry comes from Executor 1 (${flags}) and asks for approvals, but ${target.host} runs a release that cannot say how it answers them. Executor passes nothing on. Update that Executor, then restart this MCP server.`,
              }),
          ),
        );
        return { identity, token };
      });
      return target.refresh === undefined
        ? once
        : once.pipe(
            Effect.catchIf(Schema.is(ToolsSignInRequired), () =>
              Effect.andThen(target.refresh ?? Effect.void, once),
            ),
          );
    };
    const tooLoose = ({ mode }: McpWhoami) =>
      new ApprovalsTooLoose({
        message: `This entry comes from Executor 1 (${flags}) and needs approvals set to "${names[floor]}" or stricter, but the sign-in to ${target.host} has them set to "${names[mode]}", and this command cannot make it stricter. Executor passes nothing on. Run \`executor login --host ${target.host}${target.profile === undefined ? "" : ` --profile ${target.profile}`}\` in a terminal, choose "${names[floor]}" under Approvals, then restart this MCP server.`,
      });
    const { identity: signIn } = yield* identified(target.url);
    const address = new URL(target.url);
    const strictEnough = asks(signIn, floor);
    if (!strictEnough) address.searchParams.set("elicitation_mode", floor);
    const url = address.toString();
    if (!strictEnough) {
      const { identity } = yield* identified(url);
      if (!asks(identity, floor)) return yield* tooLoose(identity);
    }
    const token = target.local
      ? target.token
      : identified(url).pipe(
          Effect.filterOrFail(
            ({ identity }) => asks(identity, floor),
            ({ identity }) => tooLoose(identity),
          ),
          Effect.map(({ token }) => token),
        );
    return { ...target, url, token };
  });
