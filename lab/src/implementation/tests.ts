import { describe, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema, type Effect as EffectType, type Scope } from "effect";
import { expect } from "vitest";
import {
  runProperty,
  type PropertyContext,
  type PropertyOptions,
  type PropertyTarget,
} from "./property.ts";

export const breakTestVariable = "LAB_BREAK_TEST";

type Values<Arbs extends Record<string, Schema.Top | Arbitrary.Arbitrary<unknown>>> = {
  readonly [K in keyof Arbs]: Arbs[K] extends Schema.Top
    ? Arbs[K]["Type"]
    : Arbs[K] extends Arbitrary.Arbitrary<infer T>
      ? T
      : never;
};

const propertyTag: unique symbol = Symbol.for("@executor-js/lab/Property");

export interface Property {
  readonly [propertyTag]: (name: string, target: PropertyTarget) => void;
}

export const property = <
  const Arbs extends Record<string, Schema.Top | Arbitrary.Arbitrary<unknown>>,
  A,
  E,
  S = undefined,
>(
  arbitraries: Arbs,
  check: (
    values: Values<Arbs>,
    context: PropertyContext<S>,
  ) => EffectType.Effect<A, E, Scope.Scope>,
  options: PropertyOptions<Values<Arbs>, S> = {},
): Property => ({
  [propertyTag]: (name, target) =>
    it.effect(name, () =>
      Effect.gen(function* () {
        const arbitrary = Arbitrary.all(
          Object.fromEntries(
            Object.entries(arbitraries).map(([key, input]) => [
              key,
              Arbitrary.isArbitrary(input) ? input : Arbitrary.schema(input),
            ]),
          ),
        ) as Arbitrary.Arbitrary<Values<Arbs>>;
        const setup = (options.setup === undefined ? undefined : yield* options.setup) as S;
        yield* runProperty(target, arbitrary, check, options, setup);
      }).pipe(Effect.scoped),
    ),
});

type SurfaceBody = () => EffectType.Effect<unknown, unknown, Scope.Scope>;

type DeclaredTest = {
  readonly title: string;
  readonly knownDefects?: Readonly<Record<string, unknown>>;
};

type Declared = {
  readonly id: string;
  readonly tests: Readonly<Record<string, DeclaredTest>>;
};

type Bodies<File extends Declared> = {
  readonly [K in keyof File["tests"]]: File["tests"][K] extends { readonly invariant: string }
    ? Property
    : File["tests"][K] extends { readonly knownDefects: Readonly<Record<string, unknown>> }
      ? Property
      : SurfaceBody | Property;
};

const isProperty = (body: Property | SurfaceBody): body is Property => propertyTag in body;

export const tests = <const File extends Declared>(file: File, bodies: Bodies<File>) => {
  const only = process.env[breakTestVariable];
  const path = expect.getState().testPath ?? "";
  describe(file.id, () => {
    for (const [key, test] of Object.entries(file.tests)) {
      const id = `${file.id}.${key}`;
      if (only !== undefined && only !== id) continue;
      const body = (bodies as Readonly<Record<string, Property | SurfaceBody>>)[key];
      if (body === undefined) throw new Error(`${id} is declared but has no body.`);
      const name = `${id}: ${test.title}`;
      if (isProperty(body))
        body[propertyTag](name, {
          id,
          file: path,
          knownDefects: Object.keys(test.knownDefects ?? {}),
        });
      else it.effect(name, () => Effect.scoped(body()));
    }
  });
};

export const settled = <A, E, R>(effect: EffectType.Effect<A, E, R>) =>
  Effect.match(effect, {
    onSuccess: (value): A | E => value,
    onFailure: (error): A | E => error,
  });
