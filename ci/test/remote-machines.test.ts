import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  checkoutName,
  deletionOf,
  stoppedStates,
  sweepOf,
  type RemoteMachine,
} from "../src/implementation/remote-machines.ts";
import declarations from "./remote-machines.verifies.ts";

const index = (size: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: size - 1 }));

const states = [
  "idle",
  "ready",
  "running",
  "provisioned",
  "provisioning",
  "cloning",
  "archived",
  "error",
  "suspended",
] as const;
const roles = ["run", "base", "other", undefined] as const;
const checkouts = ["ci-docs", "ci-gate2", "ci-journeys3", "executor-next"] as const;

const machine = (at: number, state: number, role: number, checkout: number): RemoteMachine => ({
  id: `bx_${at}`,
  name: `xn-run-${checkouts[checkout]!}-20261126-1609${String(at).padStart(2, "0")}-ab${String(at % 10)}${String(at % 7)}`,
  state: states[state]!,
  role: roles[role],
});

tests(declarations, {
  "sweep-takes-only-stopped": property(
    {
      list: Schema.Array(
        Schema.Struct({ state: index(states.length), role: index(roles.length) }),
      ).check(Schema.isMaxLength(12)),
    },
    ({ list }) =>
      Effect.sync(() => {
        const machines = list.map((entry, at) => machine(at, entry.state, entry.role, 0));
        const { deleted, left } = sweepOf(machines);
        const ours = machines.filter((vm) => vm.role === "run" || vm.role === "base");
        expect(deleted).toEqual(ours.filter((vm) => stoppedStates.includes(vm.state)));
        expect(left.map((entry) => entry.machine)).toEqual(
          ours.filter((vm) => !stoppedStates.includes(vm.state)),
        );
        for (const vm of deleted) expect(["archived", "error"]).toContain(vm.state);
        expect(deleted.some((vm) => vm.state === "idle")).toBe(false);
      }),
  ),
  "delete-only-own-checkout": property(
    {
      owner: index(checkouts.length),
      asker: index(checkouts.length),
      state: index(states.length),
    },
    ({ owner, asker, state }) =>
      Effect.sync(() => {
        const target = machine(3, state, 0, owner);
        const others = [machine(1, 0, 0, asker), machine(2, 6, 1, owner)];
        const decision = deletionOf(
          [...others, target],
          target.id,
          checkoutName(checkouts[asker]!),
        );
        if (owner === asker) expect(decision).toEqual({ kind: "delete", machine: target });
        else {
          expect(decision.kind).toBe("refuse");
          if (decision.kind === "refuse") expect(decision.why).toContain(checkouts[owner]!);
        }
        expect(deletionOf([...others, target], "bx_missing", checkouts[asker]!).kind).toBe(
          "refuse",
        );
      }),
  ),
});
