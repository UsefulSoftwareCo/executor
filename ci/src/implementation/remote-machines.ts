export type RemoteMachine = {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly role: string | undefined;
};

export const stoppedStates: ReadonlyArray<string> = ["archived", "error"];

export const checkoutName = (directory: string) =>
  directory
    .toLowerCase()
    .replace(/[^a-z0-9-]/gu, "-")
    .slice(0, 24);

const runName = /^xn-run-(.+)-\d{8}-\d{6}-[0-9a-f]{4}(?:-s\d+)?$/u;

export const checkoutOf = (name: string) => runName.exec(name)?.[1];

const ofThisRepository = (machine: RemoteMachine) =>
  machine.role === "run" || machine.role === "base";

export type Sweep = {
  readonly deleted: ReadonlyArray<RemoteMachine>;
  readonly left: ReadonlyArray<{ readonly machine: RemoteMachine; readonly why: string }>;
};

export const sweepOf = (machines: ReadonlyArray<RemoteMachine>): Sweep => {
  const ours = machines.filter(ofThisRepository);
  return {
    deleted: ours.filter((machine) => stoppedStates.includes(machine.state)),
    left: ours
      .filter((machine) => !stoppedStates.includes(machine.state))
      .map((machine) => ({
        machine,
        why: `it is ${machine.state}, not stopped, so a run may be using it; once its runner ends it stops by itself within ten minutes, and a later sweep deletes it`,
      })),
  };
};

export type Deletion =
  | { readonly kind: "delete"; readonly machine: RemoteMachine }
  | { readonly kind: "refuse"; readonly why: string };

export const deletionOf = (
  machines: ReadonlyArray<RemoteMachine>,
  id: string,
  checkout: string,
): Deletion => {
  const machine = machines.find((candidate) => candidate.id === id);
  if (machine === undefined || !ofThisRepository(machine))
    return { kind: "refuse", why: `${id} is not a machine of this repository` };
  const owner = machine.role === "run" ? checkoutOf(machine.name) : undefined;
  if (owner === undefined)
    return {
      kind: "refuse",
      why: `${machine.name} is not a run machine started by bun run remote, so no checkout owns it`,
    };
  if (owner !== checkout)
    return {
      kind: "refuse",
      why: `${machine.name} was started from the checkout ${owner}, not this one (${checkout}); only that checkout may delete it`,
    };
  return { kind: "delete", machine };
};
