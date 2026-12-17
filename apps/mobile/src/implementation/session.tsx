import type { OrganizationId } from "@executor-js/hosted-server/organization";
import { Effect, Option } from "effect";
import { createContext, type ReactNode, use, useCallback, useEffect, useState } from "react";
import { context } from "./api.ts";
import { savedSession, signIn, signOut } from "./auth.ts";

export type Workspace = { readonly organization: OrganizationId; readonly slug: string };

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "signed-out"; readonly failed: boolean }
  | { readonly kind: "signed-in"; readonly workspace: Workspace }
  | { readonly kind: "unavailable" }
  | { readonly kind: "broken" };

type Session = {
  readonly state: State;
  readonly signIn: () => Promise<void>;
  readonly signOut: () => Promise<void>;
  readonly expired: () => void;
  readonly retry: () => void;
};

const SessionContext = createContext<Session | null>(null);

const broken: State = { kind: "broken" };

const load = Effect.gen(function* () {
  const saved = yield* savedSession;
  if (Option.isNone(saved)) return { kind: "signed-out", failed: false } as const;
  const found = yield* context.pipe(
    Effect.map((value) => ({
      kind: "signed-in" as const,
      workspace: { organization: value.organization, slug: value.slug },
    })),
    Effect.catchTag("SignedOut", () =>
      signOut.pipe(Effect.as({ kind: "signed-out" as const, failed: false })),
    ),
    Effect.orElseSucceed(() => ({ kind: "unavailable" as const })),
  );
  return found;
}).pipe(Effect.catchCause(() => Effect.succeed(broken)));

const forget = signOut.pipe(
  Effect.as<State>({ kind: "signed-out", failed: false }),
  Effect.catchCause(() => Effect.succeed(broken)),
);

export const SessionProvider = ({ children }: { readonly children: ReactNode }) => {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    void Effect.runPromise(load).then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  const start = useCallback(async () => {
    const outcome = await Effect.runPromise(
      signIn.pipe(
        Effect.as("signed-in" as const),
        Effect.catchTag("SignInFailed", (error) =>
          Effect.succeed(
            error.reason === "cancelled" ? ("cancelled" as const) : ("failed" as const),
          ),
        ),
        Effect.catchCause(() => Effect.succeed("broken" as const)),
      ),
    );
    if (outcome === "broken") {
      setState(broken);
      return;
    }
    if (outcome !== "signed-in") {
      setState({ kind: "signed-out", failed: outcome === "failed" });
      return;
    }
    setState({ kind: "loading" });
    setAttempt((value) => value + 1);
  }, []);

  const end = useCallback(async () => {
    setState(await Effect.runPromise(forget));
  }, []);

  const expired = useCallback(() => {
    void Effect.runPromise(forget).then(setState);
  }, []);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setAttempt((value) => value + 1);
  }, []);

  return (
    <SessionContext value={{ state, signIn: start, signOut: end, expired, retry }}>
      {children}
    </SessionContext>
  );
};

export const useSession = () => {
  const session = use(SessionContext);
  if (session === null) throw new Error("useSession is used outside SessionProvider.");
  return session;
};
