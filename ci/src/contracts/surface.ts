export type Json = null | boolean | number | string | ReadonlyArray<Json> | JsonObject;
export type JsonObject = { readonly [key: string]: Json };

export type TypedOperation = {
  readonly group: string;
  readonly endpoint: string;
  readonly middleware: ReadonlyArray<string>;
  readonly operation: JsonObject;
  readonly schemas: JsonObject;
};

export type CallerOutcome = {
  readonly caller: string;
  readonly outcome: string;
};

export type ServedRoute = {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly routerMiddleware: number;
  readonly access: ReadonlyArray<CallerOutcome>;
  readonly typed: TypedOperation | undefined;
};

export type ProbedHost = {
  readonly label: string;
  readonly callers: ReadonlyArray<string>;
};

export type ServedHost = {
  readonly hosts: ReadonlyArray<ProbedHost>;
  readonly dispatchRoutes: number;
  readonly registered: number;
  readonly routes: ReadonlyArray<ServedRoute>;
};

export type ConfigRead = {
  readonly key: string;
  readonly via: "effect-config" | "process-env";
  readonly readers: ReadonlyArray<string>;
};

export type DatabaseColumn = {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly default: string | null;
};

export type DatabaseTable = {
  readonly schema: string;
  readonly name: string;
  readonly columns: ReadonlyArray<DatabaseColumn>;
  readonly constraints: ReadonlyArray<string>;
  readonly indexes: ReadonlyArray<string>;
};

export type DatabaseSchema = {
  readonly database: string;
  readonly tables: ReadonlyArray<DatabaseTable>;
  readonly functions: ReadonlyArray<string>;
  readonly triggers: ReadonlyArray<string>;
};

export type HostReport = {
  readonly http: ServedHost;
  readonly config: ReadonlyArray<ConfigRead>;
  readonly databases: ReadonlyArray<DatabaseSchema>;
};

export type SurfaceFile = {
  readonly path: string;
  readonly contents: string;
};
