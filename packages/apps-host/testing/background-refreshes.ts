import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { DurableObject } from "cloudflare:workers";
import type { AppEntrypoint, AppInvocation } from "../../apps-next/src/contract.ts";
import type { Gates, RefreshKind } from "../../apps-next/testing/refresh-kinds.ts";
import { AppDatabase, openInvocation } from "../src/worker/app-database.ts";
import { type RefreshOutcomes, reportMark } from "./background-refresh-outcomes.ts";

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
  pass() {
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
  readonly DATABASE: DurableObjectNamespace;
  readonly GATE: Gates;
}

const patienceMs = 8_000;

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

    const cut = await list(environment.BRIEF, "cut", ["held"]);
    const cutEnded = await cut.ended();
    cut.close();
    const next = await list(environment.PATIENT, "next");
    const outcomes: RefreshOutcomes = {
      apart,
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
