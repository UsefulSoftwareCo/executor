import { useComposedRefs } from "radix-ui/internal";
import { createContext, useCallback, useContext, type Ref } from "react";
import { openerReady } from "../../contracts/opener.ts";

export type OpenerProps = {
  readonly pressIdentity?: string | undefined;
};

export const OpenerOwner = createContext<string | undefined>(undefined);

export const useOpener = <Node extends HTMLElement>(
  ref: Ref<Node> | undefined,
  pressIdentity: string | undefined,
) => {
  const owner = useContext(OpenerOwner);
  const identity =
    owner === undefined || pressIdentity === undefined ? undefined : `${owner} ${pressIdentity}`;
  const markReady = useCallback(
    (node: HTMLElement | null) => {
      if (node === null || identity === undefined) return undefined;
      Reflect.set(node, openerReady, identity);
      return () => {
        Reflect.deleteProperty(node, openerReady);
      };
    },
    [identity],
  );
  return { "data-opens": identity, ref: useComposedRefs(ref, markReady) };
};
