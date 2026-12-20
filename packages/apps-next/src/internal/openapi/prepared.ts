import { Effect } from "effect";
import { keep, type Bound, type Sized } from "../bounded-memory.ts";
import type { OpenapiOperation } from "./copied/contracts/openapi.ts";
import {
  prepareOpenapiOperation,
  type PreparedOpenapiOperation,
} from "./copied/implementation/openapi.ts";
import type * as Stored from "./stored.ts";

/**
 * Compiled account-free validators kept across calls. Preparing one bundles the operation's
 * definitions, dereferences them and compiles a validator for its input, its error responses and
 * its output; doing that on every call is the difference between a call and a listing. A key
 * names the revision and operation, both immutable, so a hit is exactly the validator the call
 * would compile. Each entry holds the definitions the operation reaches, so the memory is bounded
 * by the JSON text of those definitions and the operation as well as by count, the same unit the
 * catalog store counts in; an operation that leaves it pays for itself again.
 */
const preparedOperations = new Map<string, Sized<PreparedOpenapiOperation>>();

const keptPrepared: Bound = { entries: 128, size: 8_000_000 };

/** The JSON text an operation's prepared validators hold onto: the operation and its definitions. */
const preparedSize = (operation: OpenapiOperation, definitions: Stored.Resolved["definitions"]) =>
  JSON.stringify(operation).length + JSON.stringify(definitions).length;

export const preparedFor = (
  revision: string,
  operation: OpenapiOperation,
  definitions: Stored.Resolved["definitions"],
): Effect.Effect<PreparedOpenapiOperation> =>
  Effect.gen(function* () {
    const key = `${revision}\n${operation.name}`;
    const kept = preparedOperations.get(key);
    if (kept !== undefined) return keep(preparedOperations, key, kept, keptPrepared);
    const value = yield* prepareOpenapiOperation(operation, definitions);
    return keep(
      preparedOperations,
      key,
      { value, size: preparedSize(operation, definitions) },
      keptPrepared,
    );
  });
