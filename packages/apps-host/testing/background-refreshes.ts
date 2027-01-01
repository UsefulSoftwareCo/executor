import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { DurableObject } from "cloudflare:workers";
import type { AppEntrypoint, AppInvocation } from "../../apps-next/src/contract.ts";
import type { Gates, RefreshKind } from "../../apps-next/testing/refresh-kinds.ts";
import { AppDatabase, openInvocation } from "../src/worker/app-database.ts";
import {
  type FromTransaction,
  type RefreshOutcomes,
  reportMark,
} from "./background-refresh-outcomes.ts";

export class Database extends AppDatabase {}

const signal = () => {
  let send = () => {};
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { send, sent };
};
export class Gate extends DurableObject<unknown> {
  readonly #entered = signal();
  readonly #opened = signal();
  readonly #stopped = signal();
  readonly #met = signal();
  #passes = 0;
  #arrived = 0;
  meet(all: number) {
    this.#arrived += 1;
    if (this.#arrived >= all) this.#met.send();
    return this.#met.sent;
  }
  passes() {
    return this.#passes;
  }
  stop() {
    this.#stopped.send();
  }
  stopped() {
    return this.#stopped.sent;
  }
  pass() {
    this.#passes += 1;
    this.#entered.send();
    return this.#opened.sent;
  }
  entered() {
    return this.#entered.sent;
  }
  open() {
    this.#opened.send();
  }
}

interface Environment {
  readonly BRIEF: AppEntrypoint;
  readonly PATIENT: AppEntrypoint;
  readonly REDEPLOYED: AppEntrypoint;
  readonly DATABASE: DurableObjectNamespace;
  readonly GATE: Gates;
}

const patienceMs = 8_000;
const openMs = 500;

const started = async (
  environment: Environment,
  entrypoint: AppEntrypoint,
  database: string,
  request: Request,
) => {
  const invocation = openInvocation(environment.DATABASE.getByName(database) as never);
  const response = await entrypoint.serve(request, invocation.bridge as unknown as AppInvocation);
  const text = await response.text();
  if (!response.ok) throw new Error(`the app answered ${response.status}: ${text}`);
  return {
    text,
    logs: async () =>
      ((await invocation.reportWithin(patienceMs))?.batch?.logs ?? []).map((log) =>
        log.message.join(" "),
      ),
    ended: async () => (await invocation.reportWithin(patienceMs)) !== undefined,
    endedYet: async () => (await invocation.reportWithin(0)) !== undefined,
    close: () => invocation.end("the test is done with this call"),
  };
};

export default {
  async test(_: unknown, environment: Environment) {
    const list = (
      entrypoint: AppEntrypoint,
      name: string,
      refreshes: ReadonlyArray<RefreshKind> = [],
    ) =>
      started(
        environment,
        entrypoint,
        name,
        new Request("https://app.test/list", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ gate: name, refreshes }),
        }),
      );
    const revision = async (name: string) => {
      const read = await started(
        environment,
        environment.PATIENT,
        name,
        new Request("https://app.test/revision"),
      );
      return read.text;
    };

    const own = await list(environment.PATIENT, "own", ["held"]);
    await environment.GATE.getByName("own").entered();
    const beside = await list(environment.PATIENT, "beside");
    const besideEnded = await beside.ended();
    const ownEndedEarly = await own.endedYet();
    await environment.GATE.getByName("own").open();
    const apart = {
      besideEnded,
      ownEndedEarly,
      ownEnded: await own.ended(),
      ownRefreshed: await revision("own"),
    };

    const settled = {
      failed: await (await list(environment.PATIENT, "fails", ["fails"])).ended(),
      interrupted: await (await list(environment.PATIENT, "stops", ["interrupted"])).ended(),
    };
    const several = await list(environment.PATIENT, "several", ["held", "fails", "interrupted"]);
    await environment.GATE.getByName("several").entered();
    const severalEndedEarly = await several.endedYet();
    await environment.GATE.getByName("several").open();
    const severalEnded = await several.ended();

    const cut = await list(environment.BRIEF, "cut", ["stuck"]);
    const cutEnded = await cut.ended();
    cut.close();
    const next = await list(environment.PATIENT, "next");

    const store = (name: string, prefix = "") =>
      started(
        environment,
        environment.PATIENT,
        name,
        new Request("https://app.test/store", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prefix }),
        }),
      );
    const relist = (
      entrypoint: AppEntrypoint,
      name: string,
      {
        gate = name,
        copy = 0,
        together = 1,
        fails = false,
        prefix = "",
        transaction = "none",
        held = "",
      } = {},
    ) =>
      started(
        environment,
        entrypoint,
        name,
        new Request("https://app.test/relist", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ gate, copy, together, fails, prefix, transaction, held }),
        }),
      );
    const passes = (gate: string) => environment.GATE.getByName(gate).passes();

    const crowded = async (name: string, prefix: string) => {
      const gate = environment.GATE.getByName(name);
      await (await store(name, prefix)).ended();
      const crowd = await Promise.all(
        Array.from({ length: 5 }, () => relist(environment.PATIENT, name, { together: 5, prefix })),
      );
      await gate.entered();
      const settling = crowd.map((each) => each.ended());
      let endedCalls = 0;
      const others = new Promise<void>((resolve) => {
        for (const each of settling)
          void each.then((ended) => {
            if (ended) endedCalls += 1;
            if (endedCalls === crowd.length - 1) resolve();
          });
      });
      await Promise.race([others, Promise.all(settling)]);
      const endedEarly = endedCalls;
      const refreshes = await passes(name);
      await gate.open();
      const logs = (await Promise.all(crowd.map((each) => each.logs()))).flat();
      const after = await relist(environment.PATIENT, name, { prefix });
      return {
        listed: crowd.map((each) => each.text),
        refreshes,
        endedEarly,
        logs,
        refreshed: after.text,
      };
    };
    const atOnce = {
      plain: await crowded("crowd", ""),
      prefixed: await crowded("crowd-prefixed", "tenant/"),
    };

    const settledBeside = async (
      name: string,
      first: Awaited<ReturnType<typeof relist>>,
    ): Promise<FromTransaction> => {
      const began = await Promise.race([
        environment.GATE.getByName(name)
          .entered()
          .then(() => true),
        first.ended().then(() => false),
      ]);
      const beside = await relist(environment.PATIENT, name);
      await beside.ended();
      const refreshes = await passes(name);
      await environment.GATE.getByName(name).open();
      await first.ended();
      return { listed: first.text, began, refreshes, refreshed: await revision(name) };
    };
    const inTransaction = async (name: string, transaction: string) => {
      await (await store(name)).ended();
      return settledBeside(name, await relist(environment.PATIENT, name, { transaction }));
    };
    const inHeldTransaction = async (name: string, transaction: string) => {
      await (await store(name)).ended();
      const held = environment.GATE.getByName(`${name}-held`);
      const answering = relist(environment.PATIENT, name, { transaction, held: `${name}-held` });
      await Promise.race([held.entered(), answering]);
      const beganWhileOpen = await Promise.race([
        environment.GATE.getByName(name)
          .entered()
          .then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), openMs)),
      ]);
      await held.open();
      return { beganWhileOpen, ...(await settledBeside(name, await answering)) };
    };
    const transactions = {
      committed: await inTransaction("committed", "commits"),
      rolledBack: await inTransaction("rolled-back", "rolls back"),
      heldThenCommitted: await inHeldTransaction("held-committed", "commits"),
      heldThenRolledBack: await inHeldTransaction("held-rolled-back", "rolls back"),
    };

    await (await store("noted")).ended();
    const slow = await relist(environment.BRIEF, "noted");
    await environment.GATE.getByName("noted").stopped();
    const stopped = await slow.ended();
    const relisted = async (
      entrypoint: AppEntrypoint,
      options: { gate?: string; copy?: number; fails?: boolean } = {},
    ) => {
      const again = await relist(entrypoint, "noted", options);
      await again.ended();
      return again.text;
    };
    const noted = {
      stopped,
      listed: await relisted(environment.PATIENT),
      refreshes: await passes("noted"),
    };
    await environment.GATE.getByName("other-copy").open();
    await relisted(environment.PATIENT, { gate: "other-copy", copy: 1 });
    await environment.GATE.getByName("other-build").open();
    await relisted(environment.REDEPLOYED, { gate: "other-build", fails: true });
    const otherBuild = await passes("other-build");
    await relisted(environment.REDEPLOYED, { gate: "other-build", fails: true });
    const outcomes: RefreshOutcomes = {
      apart,
      atOnce,
      transactions,
      noted: {
        ...noted,
        otherCopy: await passes("other-copy"),
        otherBuild,
        otherBuildAgain: await passes("other-build"),
      },
      settled: {
        ...settled,
        severalEndedEarly,
        severalEnded,
        severalRefreshed: await revision("several"),
      },
      cutOff: { cutEnded, nextEnded: await next.ended() },
    };
    console.log(`${reportMark}${JSON.stringify(outcomes)}`);
  },
};
