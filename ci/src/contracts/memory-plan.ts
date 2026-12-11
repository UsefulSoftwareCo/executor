export type JourneyKind = "local" | "cloud" | "self-host";
export type HostedProduct = Exclude<JourneyKind, "local">;

export interface MemoryNeeds {
  readonly measuredOn: string;
  readonly baseMb: number;
  readonly perWorkerMb: Readonly<Record<JourneyKind, number>>;
  readonly productMb: Readonly<Record<HostedProduct, number>>;
  readonly headroom: number;
}

export const runtimeStorageNeeds = {
  measuredOn: "a Linux machine with 16 GB and 8 CPUs, the peak of du every 30 s over whole runs",
  cloudMb: 92,
  selfHostMb: 87,
} as const;

export const measuredNeeds: MemoryNeeds = {
  measuredOn:
    "a Linux machine with 16 GB and 8 CPUs, peak memory in use above the idle machine, sampled every 2 s over whole runs",
  baseMb: 1200,
  perWorkerMb: { local: 2200, "self-host": 1300 + runtimeStorageNeeds.selfHostMb, cloud: 600 },
  productMb: { cloud: 11000 + runtimeStorageNeeds.cloudMb, "self-host": 900 },
  headroom: 1.1,
};

export interface MemoryRequest {
  readonly workers: number;
  readonly journeys: number;
  readonly kinds: ReadonlyArray<JourneyKind>;
  readonly availableMb: number;
}

export type MemoryPlan =
  | { readonly fits: true; readonly needMb: number; readonly workers: number }
  | {
      readonly fits: false;
      readonly needMb: number;
      readonly workers: number;
      readonly message: string;
    };

const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
const named: Record<JourneyKind, string> = {
  local: "Local",
  cloud: "Cloud",
  "self-host": "self-host",
};
const hosted = (kinds: ReadonlyArray<JourneyKind>) =>
  [...new Set(kinds)].filter((kind): kind is HostedProduct => kind !== "local");
const perWorker = (needs: MemoryNeeds, kinds: ReadonlyArray<JourneyKind>) =>
  Math.max(0, ...kinds.map((kind) => needs.perWorkerMb[kind]));

export const memoryNeed = (
  needs: MemoryNeeds,
  workers: number,
  kinds: ReadonlyArray<JourneyKind>,
) =>
  Math.ceil(
    (needs.baseMb +
      workers * perWorker(needs, kinds) +
      hosted(kinds).reduce((sum, product) => sum + needs.productMb[product], 0)) *
      needs.headroom,
  );

export const memoryPlan = (needs: MemoryNeeds, request: MemoryRequest): MemoryPlan => {
  const workers = Math.max(1, Math.min(request.workers, request.journeys));
  const needMb = memoryNeed(needs, workers, request.kinds);
  if (needMb <= request.availableMb) return { fits: true, needMb, workers };
  const fitting = Array.from({ length: workers - 1 }, (_, index) => workers - 1 - index).find(
    (fewer) => memoryNeed(needs, fewer, request.kinds) <= request.availableMb,
  );
  const dearest = [...new Set(request.kinds)].reduce<JourneyKind | undefined>(
    (best, kind) =>
      best === undefined || needs.perWorkerMb[kind] > needs.perWorkerMb[best] ? kind : best,
    undefined,
  );
  const parts = [
    `${gb(needs.baseMb)} for the run`,
    `${workers} × ${gb(perWorker(needs, request.kinds))} per worker${dearest === undefined ? "" : ` (a ${named[dearest]} journey's)`}`,
    ...hosted(request.kinds).map(
      (product) => `${gb(needs.productMb[product])} for ${named[product]}`,
    ),
  ];
  return {
    fits: false,
    needMb,
    workers,
    message: [
      `these journeys need about ${gb(needMb)} of memory with ${workers} ${workers === 1 ? "worker" : "workers"}: ${parts.join(", ")}, plus ${Math.round((needs.headroom - 1) * 100)}% headroom, measured on ${needs.measuredOn}. This machine has ${gb(request.availableMb)} available.`,
      fitting === undefined
        ? workers === 1
          ? `Not even one worker fits: use a machine with at least ${gb(needMb)} available.`
          : `Not even one worker fits: this run needs a machine with at least ${gb(needMb)} available with ${workers} workers, and one worker (--workers 1) would fit in ${gb(memoryNeed(needs, 1, request.kinds))}.`
        : `${fitting} ${fitting === 1 ? "worker fits" : "workers fit"} (--workers ${fitting}), or use a machine with at least ${gb(needMb)} available.`,
      "A run that does not fit has the kernel kill a browser or a product part-way, and every journey running then has no verdict.",
    ].join(" "),
  };
};

export const memoryRefusalExitCode = 75;
