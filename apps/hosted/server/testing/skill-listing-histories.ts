import { Effect } from "effect";
import {
  accountOf,
  makeStepClock,
  type Change,
  type Fault,
  type Grant,
  type Load,
  type skillListings,
} from "./mcp-skill-listing.ts";

export type AppKind = "mine" | "team" | "both" | "neither" | "grouped" | "packaged";
export type ChangeKind =
  | "withdraw"
  | "share again"
  | "leave the group"
  | "become an admin"
  | "switch my account"
  | "unlink my account"
  | "link my account"
  | "switch the team's account"
  | "unlink the team's account"
  | "link the team's account"
  | "replace my credentials"
  | "replace the team's credentials"
  | "revoke"
  | "allow my first account"
  | "allow my second account"
  | "allow the first half"
  | "allow everything";
export interface History {
  readonly apps: ReadonlyArray<AppKind>;
  readonly kept: boolean;
  readonly slow: ReadonlyArray<{ readonly app: number; readonly millis: number }>;
  readonly changes: ReadonlyArray<{
    readonly kind: ChangeKind;
    readonly app: number;
    readonly at: number;
  }>;
  readonly lists: ReadonlyArray<number>;
}
export type FaultAt = (statement: string, position: number, at: number) => Fault | undefined;

type Linked = 0 | 1 | undefined;
interface Resources {
  readonly usable: ReadonlyArray<boolean>;
  readonly mine: ReadonlyArray<Linked>;
  readonly team: ReadonlyArray<Linked>;
}
export interface State extends Resources {
  readonly from: number;
  readonly grant: Grant;
  readonly credentials: Load["credentials"];
}

const wantsMine = (kind: AppKind) => kind === "mine" || kind === "both";
const wantsTeam = (kind: AppKind) => kind === "team" || kind === "both";
const other = (linked: Linked) => (linked === 0 ? 1 : 0);
const at = <A>(list: ReadonlyArray<A>, index: number, value: A) =>
  list.map((known, position) => (position === index ? value : known));

export const shownFor = (kind: AppKind, app: number, state: State) => {
  const { grant } = state;
  if (grant === "revoked" || state.usable[app] !== true) return undefined;
  if (grant !== "everything" && !grant.apps.includes(app)) return undefined;
  if (kind === "packaged") return `packaged with app_${app}`;
  const used: Array<string> = [];
  if (wantsTeam(kind)) {
    if (state.team[app] === undefined) return undefined;
    used.push(`acc_ben_${state.team[app]}`);
  }
  if (wantsMine(kind)) {
    const mine = state.mine[app];
    if (mine === undefined) return undefined;
    if (grant !== "everything" && grant.pinned.length > 0 && !grant.pinned.includes(mine))
      return undefined;
    used.push(`acc_ada_${mine}`);
  }
  return ranWith(app, used.join(" "));
};

const ranWith = (app: number, used: string) =>
  `app_${app} run with ${used === "" ? "nothing" : used}`;
const appOf = (skill: string) => Number(/app_(\d+)/.exec(skill)?.[1]);

export const replay = (
  listingHost: Effect.Success<typeof skillListings>,
  history: History,
  faultAt?: FaultAt,
) =>
  Effect.gen(function* () {
    const { apps } = history;
    const time = makeStepClock();
    const host = yield* listingHost(
      apps.map((kind) => ({
        mine: wantsMine(kind) ? ("one" as const) : ("none" as const),
        team: wantsTeam(kind) ? ("one" as const) : ("none" as const),
        own: wantsMine(kind) ? ([0] as const) : [],
        shared: wantsTeam(kind) ? ([0] as const) : [],
        audience: kind === "grouped" ? ("ada's group" as const) : ("everyone" as const),
        skills: kind === "packaged" ? ("packaged" as const) : ("served" as const),
      })),
      { time, stored: true },
    );
    const lists = yield* host.passTime(Effect.forEach(history.lists, () => host.connect));
    if (history.kept && lists[0] !== undefined) {
      yield* host.passTime(lists[0]);
      yield* host.passTime(Effect.sleep(120_000));
    }
    const millis = (app: number) => history.slow.find((slow) => slow.app === app)?.millis ?? 10;
    host.world.evaluate = (app) => Effect.sleep(millis(app));
    host.world.recall = (app) => Effect.sleep(millis(app));
    host.world.readPackage = (app) => Effect.sleep(millis(app));
    host.world.loads.length = 0;

    const started = time.now();
    const before = host.statements.length;
    if (faultAt !== undefined)
      host.world.fault = (statement, position) =>
        faultAt(statement, position - before, time.now() - started);

    const everything: Grant = "everything";
    const states: Array<State> = [
      {
        from: 0,
        grant: everything,
        credentials: {},
        usable: apps.map(() => true),
        mine: apps.map((kind) => (wantsMine(kind) ? (0 as const) : undefined)),
        team: apps.map((kind) => (wantsTeam(kind) ? (0 as const) : undefined)),
      },
    ];
    const change = (
      { kind, app: asked }: History["changes"][number],
      state: State,
    ): { readonly make: Effect.Effect<unknown, unknown>; readonly next: Partial<State> } => {
      const app = asked % apps.length;
      const grant = (granted: Grant) => ({
        make: Effect.sync(() => {
          host.world.grant = granted;
        }),
        next: { grant: granted },
      });
      const every = apps.map((_kind, index) => index);
      const nothing = { make: Effect.void, next: {} };
      const linking = (slot: "mine" | "team", to: Linked) => {
        const linked = state[slot][app];
        const person = slot === "mine" ? "ada" : "ben";
        const wanted = apps[app];
        if (wanted === undefined || !(slot === "mine" ? wantsMine(wanted) : wantsTeam(wanted)))
          return nothing;
        const next = { [slot]: at(state[slot], app, to) };
        if (to === undefined) return { make: host.unlink(app, slot), next };
        if (linked === undefined) return { make: host.link(app, slot, person, to), next };
        return { make: host.relink(app, slot, linked, to), next };
      };
      const replacing = (slot: "mine" | "team") => {
        const linked = state[slot][app];
        if (linked === undefined) return nothing;
        const person = slot === "mine" ? "ada" : "ben";
        const account = accountOf(person, linked);
        const { credentials } = state;
        return {
          make: host.replaceCredentials(person, linked),
          next: { credentials: { ...credentials, [account]: (credentials[account] ?? 0) + 1 } },
        };
      };
      switch (kind) {
        case "withdraw":
          return { make: host.withdraw(app), next: { usable: at(state.usable, app, false) } };
        case "share again":
          return { make: host.share(app), next: { usable: at(state.usable, app, true) } };
        case "leave the group":
          return {
            make: host.leaveGroup,
            next: {
              usable: state.usable.map((usable, index) => usable && apps[index] !== "grouped"),
            },
          };
        case "become an admin":
          return { make: host.changeRole("admin"), next: {} };
        case "switch my account":
          return linking("mine", other(state.mine[app]));
        case "unlink my account":
          return linking("mine", undefined);
        case "link my account":
          return state.mine[app] === undefined ? linking("mine", 1) : nothing;
        case "switch the team's account":
          return linking("team", other(state.team[app]));
        case "unlink the team's account":
          return linking("team", undefined);
        case "link the team's account":
          return state.team[app] === undefined ? linking("team", 1) : nothing;
        case "replace my credentials":
          return replacing("mine");
        case "replace the team's credentials":
          return replacing("team");
        case "revoke":
          return grant("revoked");
        case "allow my first account":
          return grant({ apps: every, pinned: [0] });
        case "allow my second account":
          return grant({ apps: every, pinned: [1] });
        case "allow the first half":
          return grant({ apps: every.slice(0, Math.ceil(apps.length / 2)), pinned: [] });
        case "allow everything":
          return grant("everything");
      }
    };
    const changes = history.changes
      .toSorted((left, right) => left.at - right.at)
      .map((made): Change => {
        const state = states[states.length - 1];
        if (state === undefined) return { at: made.at, make: Effect.void };
        const { make, next } = change(made, state);
        states.push({ ...state, ...next, from: made.at });
        return { at: made.at, make };
      });
    const answers: Array<{ started: number; ended: number; skills: ReadonlyArray<string> }> = [];
    yield* host.passTime(
      Effect.andThen(
        Effect.forEach(
          lists,
          (list, index) =>
            Effect.gen(function* () {
              yield* Effect.sleep(history.lists[index] ?? 0);
              const began = time.now() - started;
              const skills = yield* list;
              answers[index] = { started: began, ended: time.now() - started, skills };
            }),
          { concurrency: "unbounded" },
        ),
        Effect.sleep(70_000),
      ),
      changes,
    );
    return {
      apps,
      states,
      answers,
      loads: host.world.loads.map((load): Load => ({
        ...load,
        began: load.began - started,
        ended: load.ended - started,
      })),
      statements: host.statements.slice(before),
      admits: host.admits,
    };
  });

const statesDuring = (states: ReadonlyArray<State>, from: number, to: number) =>
  states.filter((state, index) => state.from <= to && (states[index + 1]?.from ?? Infinity) > from);
const allowing = (state: State): State => ({ ...state, grant: "everything" });

export const shownWrongly = (
  { apps, states, answers, loads }: Replayed,
  since: "loaded" | "began",
  readMillis = 0,
) =>
  answers.flatMap(({ started, ended, skills }) =>
    skills.filter((skill) => {
      const app = appOf(skill);
      const load = loads.find(
        (load) =>
          load.app === app &&
          load.ended >= started &&
          load.ended <= ended &&
          (load.from !== "the app" || skill === ranWith(app, load.used)),
      );
      const from = load === undefined ? started : since === "loaded" ? load.ended : load.began;
      return !statesDuring(states, Math.max(started, from - readMillis), ended).some(
        (state) => shownFor(apps[app] ?? "neither", app, allowing(state)) === skill,
      );
    }),
  );

export const leftOut = ({ apps, states, answers }: Replayed) =>
  answers.flatMap(({ started, ended, skills }) =>
    apps.flatMap((kind, app) => {
      const could = new Set(
        statesDuring(states, started, ended).map((state) => shownFor(kind, app, state)),
      );
      return could.has(undefined) || skills.some((skill) => appOf(skill) === app) ? [] : [app];
    }),
  );

const lostFor = (states: ReadonlyArray<State>, at: number, may: (state: State) => boolean) => {
  const last = states.findLastIndex((state) => state.from <= at && may(state));
  const next = states[last + 1];
  return next === undefined || next.from > at ? 0 : at - next.from;
};
export const startedLate = ({ apps, states, loads }: Replayed) =>
  loads
    .filter((load) => load.from === "the app")
    .map((load) =>
      lostFor(
        states,
        load.began,
        (state) =>
          shownFor(apps[load.app] ?? "neither", load.app, state) === ranWith(load.app, load.used) &&
          Object.entries(load.credentials).every(
            ([account, replaced]) => replaced === (state.credentials[account] ?? 0),
          ),
      ),
    );
export const listedLate = ({ apps, states, answers, loads }: Replayed) =>
  answers.flatMap(({ started, ended, skills }) =>
    skills.flatMap((skill) => {
      const app = appOf(skill);
      const load = loads.find(
        (load) => load.app === app && load.ended >= started && load.ended <= ended,
      );
      return load === undefined
        ? []
        : [
            lostFor(
              states,
              load.began,
              (state) => shownFor(apps[app] ?? "neither", app, state) !== undefined,
            ),
          ];
    }),
  );

export type Replayed = Effect.Success<ReturnType<typeof replay>>;
