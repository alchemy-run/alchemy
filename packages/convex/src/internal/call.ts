/**
 * Calls a function through a Convex client, typed by its declaration.
 * @effect-diagnostics anyUnknownInErrorContext:off
 */

import { type FunctionReference, makeFunctionReference } from "convex/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ConvexFunctionError } from "../Errors.ts";
import {
  convexErrorData,
  decodeFailure,
  decodeSuccess,
  encodeArgs,
  type FunctionDeclaration,
} from "../Function.ts";

export type Send = (
  reference: FunctionReference<any>,
  args: Record<string, unknown>,
) => Promise<unknown>;

/** A thrown error as the call's typed failure, or a `ConvexFunctionError`. */
export const rejected = (fn: FunctionDeclaration, cause: unknown) =>
  Option.match(convexErrorData(cause), {
    onNone: () =>
      Effect.fail(
        new ConvexFunctionError({
          path: fn.path,
          message: String((cause as Error)?.message ?? cause),
        }),
      ),
    onSome: (data) =>
      decodeFailure(fn, data, cause).pipe(
        Effect.catchDefect(() =>
          Effect.fail(
            new ConvexFunctionError({ path: fn.path, message: "undeclared failure", data }),
          ),
        ),
      ),
  });

export const call = (send: Send) =>
  Effect.fn(function* (fn: FunctionDeclaration, args: unknown) {
    const encoded = yield* encodeArgs(fn, args);
    // Settle here: what a rejection means depends on the declaration.
    const settled = yield* Effect.promise(() =>
      send(makeFunctionReference(fn.path), encoded).then(
        (value) => ({ _tag: "Resolved" as const, value }),
        (cause: unknown) => ({ _tag: "Rejected" as const, cause }),
      ),
    );
    if (settled._tag === "Rejected") return yield* rejected(fn, settled.cause);
    return yield* decodeSuccess(fn, settled.value);
  });
