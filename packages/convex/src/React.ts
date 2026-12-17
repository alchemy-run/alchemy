/**
 * React hooks for Convex functions, typed by their declarations. Wrap the app
 * in Convex's own `ConvexProvider`; these hooks use its client.
 * @effect-diagnostics anyUnknownInErrorContext:off
 */

import {
  useAction as useConvexAction,
  useMutation as useConvexMutation,
  useQueries,
} from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { useCallback, useMemo } from "react";
import type { CallError, Callable } from "./Client.ts";
import { ConvexFunctionError } from "./Errors.ts";
import {
  type Args,
  convexErrorData,
  type Failure,
  failureSchemas,
  type FunctionDeclaration,
  type Success,
} from "./Function.ts";
import { call } from "./internal/call.ts";

/** A query's latest result: loading, its decoded value, or its typed failure. */
export type QueryResult<F extends Callable<"query">> =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Success"; readonly value: Success<F> }
  | { readonly _tag: "Failure"; readonly error: Failure<F> | CallError };

const loading = { _tag: "Loading" } as const;

// The error is the declaration's failure, a CallError, or a SchemaError.
const failedWith = <F extends Callable<"query">>(error: unknown): QueryResult<F> => ({
  _tag: "Failure",
  error: error as Failure<F> | CallError,
});

/** The first error an `Exit` failed with. */
const errorOf = <E>(cause: Cause.Cause<E>) =>
  Option.getOrElse(Cause.findErrorOption(cause), () => Cause.squash(cause) as E);

/** A query's rejection as its declared failure, or a `ConvexFunctionError`. */
const failureOf = (fn: FunctionDeclaration, error: Error) =>
  Option.match(convexErrorData(error), {
    onNone: () => new ConvexFunctionError({ path: fn.path, message: error.message }),
    onSome: (data) => {
      for (const schema of failureSchemas(fn)) {
        const decoded = Schema.decodeUnknownExit(schema)(data);
        if (decoded._tag === "Success") return decoded.value;
      }
      return new ConvexFunctionError({ path: fn.path, message: "undeclared failure", data });
    },
  });

/**
 * Subscribe to a query. The component re-renders with each new result, which
 * is decoded by the declaration's schema. Pass `"skip"` to not subscribe yet.
 *
 * ### Reading in a Component
 * **Example:** A channel's messages
 * ```tsx
 * import * as Convex from "@alchemy.run/convex/React";
 * import { ListMessages } from "../src/messages.ts";
 *
 * function Channel({ channel }: { channel: string }) {
 *   const messages = Convex.useQuery(ListMessages, { channel });
 *   switch (messages._tag) {
 *     case "Loading":
 *       return <p>Loading…</p>;
 *     case "Failure":
 *       return <p>{messages.error._tag}</p>;
 *     case "Success":
 *       return messages.value.map((m) => <p key={m._id}>{m.body}</p>);
 *   }
 * }
 * ```
 *
 * @primitive
 * @product Functions
 */
export const useQuery = <F extends Callable<"query">>(
  fn: F,
  args: Args<F> | "skip",
): QueryResult<F> => {
  const encoded = args === "skip" ? undefined : Schema.encodeExit(fn.args)(args);
  // Convex compares queries by their JSON, so a new args object is no new subscription.
  const raw = useQueries(
    encoded?._tag === "Success"
      ? {
          result: {
            query: makeFunctionReference<"query">(fn.path),
            args: encoded.value as Record<string, Value>,
          },
        }
      : {},
  ).result as unknown;
  return useMemo((): QueryResult<F> => {
    if (encoded?._tag === "Failure") return encoded.cause.pipe(errorOf, failedWith<F>);
    if (raw === undefined) return loading;
    if (Predicate.isError(raw)) return failedWith(failureOf(fn, raw));
    if (fn.returns === undefined) return { _tag: "Success", value: undefined as Success<F> };
    const decoded = Schema.decodeUnknownExit(fn.returns)(raw);
    return decoded._tag === "Success"
      ? { _tag: "Success", value: decoded.value as Success<F> }
      : decoded.cause.pipe(errorOf, failedWith<F>);
    // `encoded` is new each render; its failure is fixed by `args`' JSON.
  }, [fn, raw, encoded?._tag]);
};

/** Runs a mutation or action, settling with its decoded value or typed failure. */
export type Run<F extends FunctionDeclaration> = (
  args: Args<F>,
) => Promise<Exit.Exit<Success<F>, Failure<F> | CallError>>;

/**
 * A function that runs a mutation. Its promise never rejects: it settles
 * with an `Exit` holding the decoded value or the typed failure.
 *
 * ### Writing from a Component
 * **Example:** Send a message
 * ```tsx
 * const send = Convex.useMutation(AddMessage);
 * const onSubmit = async (body: string) => {
 *   const exit = await send({ channel, body });
 *   if (exit._tag === "Failure") setError(Cause.squash(exit.cause));
 * };
 * ```
 *
 * @primitive
 * @product Functions
 */
export const useMutation = <F extends Callable<"mutation">>(fn: F): Run<F> => {
  const mutate = useConvexMutation(makeFunctionReference<"mutation">(fn.path));
  return useCallback(
    (args: Args<F>) =>
      Effect.runPromiseExit(call((_, encoded) => mutate(encoded))(fn, args)) as ReturnType<Run<F>>,
    [fn, mutate],
  );
};

/**
 * A function that runs an action, like {@link useMutation}.
 *
 * **Example:** Summarize a channel
 * ```tsx
 * const summarize = Convex.useAction(Summarize);
 * const exit = await summarize({ channel });
 * ```
 *
 * @primitive
 * @product Functions
 */
export const useAction = <F extends Callable<"action">>(fn: F): Run<F> => {
  const act = useConvexAction(makeFunctionReference<"action">(fn.path));
  return useCallback(
    (args: Args<F>) =>
      Effect.runPromiseExit(call((_, encoded) => act(encoded))(fn, args)) as ReturnType<Run<F>>,
    [fn, act],
  );
};
