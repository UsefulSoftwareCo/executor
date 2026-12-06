import { Effect, Schema } from "effect";
import type { FileSystem, Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { HttpClient } from "effect/http";
import type { FileRole, ProductId, ProductRecord, ProductTarget } from "../contracts/products.ts";

export class RecipeFailed extends Schema.TaggedError<RecipeFailed>()("RecipeFailed", {
  product: Schema.String,
  reason: Schema.String,
}) {}

export type BuildHost = "linux" | "darwin" | "win32";

export interface Output {
  readonly path: string;
  readonly role: FileRole;
  readonly kind: "file" | "tree";
}

export interface Tools {
  readonly root: string;
  readonly scratch: string;
  readonly version: string | undefined;
  readonly key: string;
  readonly id: string;
  readonly product: (id: ProductId) => string;
  readonly record: (id: ProductId) => ProductRecord;
  readonly log: string;
  readonly fail: (reason: string) => RecipeFailed;
  readonly run: (
    command: string,
    args: ReadonlyArray<string>,
    options?: RunOptions,
  ) => Effect.Effect<
    void,
    RecipeFailed,
    FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
  >;
  readonly capture: (
    command: string,
    args: ReadonlyArray<string>,
    options?: RunOptions,
  ) => Effect.Effect<string, RecipeFailed, ChildProcessSpawner.ChildProcessSpawner>;
}

export interface BuildContext extends Tools {
  readonly out: string;
}

export interface CheckContext extends Tools {
  readonly files: string;
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly extendEnv?: boolean;
}

export const failure =
  (tools: Pick<Tools, "fail">) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, RecipeFailed, R> =>
    effect.pipe(
      Effect.mapError((error) =>
        error instanceof RecipeFailed ? error : tools.fail(describeError(error)),
      ),
      Effect.catchDefect((defect) => Effect.fail(tools.fail(describeError(defect)))),
    );

const describeError = (error: unknown): string => {
  if (typeof error === "string") return error;
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause === undefined ? "" : `: ${describeError(error.cause)}`;
  return `${error.message}${cause}`;
};

export type RecipeServices =
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
  | HttpClient.HttpClient;

export type Facts = Readonly<Record<string, string>>;

export interface Recipe {
  readonly id: ProductId;
  readonly target: ProductTarget;
  readonly versioned: boolean;
  readonly needsSigning: boolean;
  readonly signs?: boolean;
  readonly fetchesNeeds?: boolean;
  readonly buildsOn: ReadonlyArray<BuildHost>;
  readonly sources: ReadonlyArray<string>;
  readonly needs: ReadonlyArray<ProductId>;
  readonly values: Readonly<Record<string, string>>;
  readonly outputs: (version: string) => ReadonlyArray<Output>;
  readonly writesSourceTree: boolean;
  readonly build: (
    context: BuildContext,
  ) => Effect.Effect<Facts | void, RecipeFailed, RecipeServices>;
  readonly check: (context: CheckContext) => Effect.Effect<Facts, RecipeFailed, RecipeServices>;
}

export const noCheck = (): Effect.Effect<Facts> => Effect.succeed({});
