import { Effect } from "effect";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { accounts } from "./api.ts";
import { signIn } from "./auth.ts";
import type { Accounts, Workspace } from "./identities.ts";

type State =
  | { readonly kind: "loading" | "unavailable" | "broken" }
  | { readonly kind: "ready"; readonly accounts: Accounts };

type Session = {
  readonly state: State;
  readonly workspace: Workspace | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly signIn: () => void;
  readonly select: (id: string) => void;
  readonly signOut: (id: string) => void;
  readonly expired: (id: string) => void;
  readonly retry: () => void;
};

const SessionContext = createContext<Session | null>(null);

const restore = accounts.restore.pipe(
  Effect.map((accounts): State => ({ kind: "ready", accounts })),
  Effect.catchTag("CloudUnavailable", () => Effect.succeed<State>({ kind: "unavailable" })),
  Effect.catchCause(() => Effect.succeed<State>({ kind: "broken" })),
);

const add = signIn.pipe(Effect.flatMap(accounts.add));
type Operation = typeof add;

export const SessionProvider = ({ children }: { readonly children: ReactNode }) => {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const workspace = state.kind === "ready" ? state.accounts.active : null;
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setError(null);
    setAttempt((value) => value + 1);
  }, []);
  useEffect(() => {
    let current = true;
    void Effect.runPromise(restore).then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  const run = useCallback((operation: Operation, selected?: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    void Effect.runPromise(
      operation.pipe(
        Effect.match({
          onSuccess: (accounts) => {
            setState({ kind: "ready", accounts });
            if (selected && accounts.active?.id !== selected)
              setError("This sign-in expired. Add the account again.");
          },
          onFailure: (error) => {
            switch (error._tag) {
              case "StorageFailure":
                setState({ kind: "broken" });
                return;
              case "CloudUnavailable":
                setError("Executor Cloud can't be reached right now.");
                return;
              case "SignInFailed":
                if (error.reason === "cancelled") return;
                break;
            }
            setError("Sign-in didn't finish. Try again.");
          },
        }),
      ),
    )
      .catch(() => setState({ kind: "broken" }))
      .finally(() => {
        pending.current = false;
        setBusy(false);
      });
  }, []);

  const expired = useCallback((id: string) => {
    void Effect.runPromise(accounts.forget(id)).then(
      (accounts) => {
        setState((current) =>
          current.kind === "ready" && current.accounts.active?.id === id
            ? { kind: "ready", accounts }
            : current,
        );
      },
      () => setState({ kind: "broken" }),
    );
  }, []);

  return (
    <SessionContext
      value={{
        state,
        workspace,
        busy,
        error,
        signIn: () => run(add),
        signOut: (id) => run(accounts.signOut(id)),
        select: (id) => run(accounts.select(id), id),
        expired,
        retry,
      }}
    >
      {children}
    </SessionContext>
  );
};

export const useSession = () => {
  const session = use(SessionContext);
  if (session === null) throw new Error("useSession is used outside SessionProvider.");
  return session;
};
