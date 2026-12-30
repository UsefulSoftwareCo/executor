import { useSyncExternalStore } from "react";
import { useSettling } from "./settle.ts";

const unchanging = () => () => {};

export const useHydrated = () => {
  const hydrated = useSyncExternalStore(
    unchanging,
    () => true,
    () => false,
  );
  useSettling(!hydrated);
  return hydrated;
};
