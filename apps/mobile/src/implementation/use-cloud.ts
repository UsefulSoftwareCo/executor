import { Effect, Schema } from "effect";
import { SignedOut } from "../contracts/cloud.ts";
import { useCallback, useEffect, useState } from "react";
import { useSession, type Workspace } from "./session.tsx";

export type Loaded<A> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: A; readonly stale: boolean }
  | { readonly kind: "failed" };

export const useCloud = <A, E>(read: (workspace: Workspace) => Effect.Effect<A, E>) => {
  const { state, expired } = useSession();
  const [loaded, setLoaded] = useState<Loaded<A>>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const workspace = state.kind === "signed-in" ? state.workspace : null;

  const load = useCallback(
    (from: Workspace) =>
      Effect.runPromise(
        read(from).pipe(
          Effect.map((value) => ({ kind: "ready" as const, value, stale: false })),
          Effect.catchIf(Schema.is(SignedOut), () =>
            Effect.succeed({ kind: "signed-out" as const }),
          ),
          Effect.orElseSucceed(() => ({ kind: "failed" as const })),
        ),
      ),
    [read],
  );

  const apply = useCallback(
    (result: Awaited<ReturnType<typeof load>>) => {
      if (result.kind === "signed-out") expired();
      else
        setLoaded((previous) =>
          result.kind === "failed" && previous.kind === "ready"
            ? { ...previous, stale: true }
            : result,
        );
    },
    [expired],
  );

  useEffect(() => {
    if (workspace === null) return;
    let current = true;
    void load(workspace).then((result) => {
      if (current) apply(result);
    });
    return () => {
      current = false;
    };
  }, [workspace, load, apply]);

  const refresh = useCallback(async () => {
    if (workspace === null) return;
    setRefreshing(true);
    apply(await load(workspace));
    setRefreshing(false);
  }, [workspace, load, apply]);

  return { loaded, refreshing, refresh };
};
