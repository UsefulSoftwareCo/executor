import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { Context, Effect, Schema } from "effect";

const Departed = Schema.Struct({
  userId: Schema.NonEmptyString,
  organizationId: Schema.NonEmptyString,
});
const Removed = Schema.Struct({ member: Departed });

export type MemberDeparted = (organization: string, member: string) => Effect.Effect<void, unknown>;

export class SelfHostMemberDeparted extends Context.Reference<MemberDeparted | undefined>(
  "self-host/MemberDeparted",
  { defaultValue: () => undefined },
) {}

const departedMember = (path: string | undefined, returned: unknown) =>
  path === "/organization/remove-member"
    ? Schema.decodeUnknownOption(Removed)(returned).pipe((found) =>
        found._tag === "Some" ? found.value.member : undefined,
      )
    : path === "/organization/leave"
      ? Schema.decodeUnknownOption(Departed)(returned).pipe((found) =>
          found._tag === "Some" ? found.value : undefined,
        )
      : undefined;

export const selfHostMemberDeparture = (departed: MemberDeparted) =>
  ({
    id: "executor-self-host-member-departure",
    hooks: {
      after: [
        {
          matcher: (context) =>
            context.path === "/organization/remove-member" ||
            context.path === "/organization/leave",
          handler: createAuthMiddleware(async (context) => {
            const member = departedMember(context.path, context.context.returned);
            if (member === undefined) return;
            await Effect.runPromise(Effect.ignore(departed(member.organizationId, member.userId)));
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
