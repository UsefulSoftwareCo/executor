import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { Query } from "../../contracts/dashboard.ts";
import { useLate } from "../hooks/late.ts";

type Reads = ReadonlyArray<Query<unknown, unknown>>;

const unchanging = () => () => {};

const useDrawnByServer = () => {
  const [drawn] = useState(
    useSyncExternalStore(
      unchanging,
      () => false,
      () => true,
    ),
  );
  return drawn;
};

export function AfterReads({
  reads,
  children,
}: {
  readonly reads: Reads;
  readonly children: ReactNode;
}) {
  const drawn = useDrawnByServer();
  const late = useLate(true);
  return (
    <>
      {reads.map((read, index) => (
        <StartedRead key={index} read={read} />
      ))}
      <Following reads={reads} late={drawn || late}>
        {children}
      </Following>
    </>
  );
}

function StartedRead({ read }: { readonly read: Reads[number] }) {
  useAtomMount(read);
  return null;
}

function Following({
  reads,
  late,
  children,
}: {
  readonly reads: Reads;
  readonly late: boolean;
  readonly children: ReactNode;
}) {
  const [read, ...rest] = reads;
  if (read === undefined) return children;
  return (
    <FollowingRead read={read} late={late}>
      <Following reads={rest} late={late}>
        {children}
      </Following>
    </FollowingRead>
  );
}

function FollowingRead({
  read,
  late,
  children,
}: {
  readonly read: Reads[number];
  readonly late: boolean;
  readonly children: ReactNode;
}) {
  const unread = AsyncResult.isInitial(useAtomValue(read));
  return unread && !late ? null : children;
}
