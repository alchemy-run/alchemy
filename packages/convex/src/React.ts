/**
 * React hooks whose errors are typed. They take a function from
 * {@link api}, like Convex's own hooks, and use the same `ConvexProvider`.
 *
 * Convex's hooks also work with `api`. `useQuery` from `convex/react` throws
 * while rendering when a query fails, and its `useMutation` rejects with a
 * `ConvexError<any>`. Use Convex's hooks for what these don't have, such as
 * optimistic updates and pagination.
 *
 * **Example:** Read and write in a component
 * ```tsx
 * import { api as apiOf } from "@alchemy.run/convex/Api";
 * import { useMutation, useQuery } from "@alchemy.run/convex/React";
 * import type { Backend } from "./Backend.ts";
 *
 * const api = apiOf<typeof Backend>();
 *
 * function Channel({ channel }: { channel: string }) {
 *   const messages = useQuery(api.messages.list, { channel });
 *   const addMessage = useMutation(api.messages.add);
 *   const [notice, setNotice] = useState("");
 *
 *   const send = async (body: string) => {
 *     const added = await addMessage({ channel, body });
 *     // The error that `messages:add` declares, or a ConvexFunctionError.
 *     if (added._tag === "Failure") setNotice(added.error._tag);
 *   };
 *
 *   if (messages._tag === "Loading") return <p>Loading…</p>;
 *   if (messages._tag === "Failure") return <p>{messages.error.message}</p>;
 *   return messages.value.map((message) => <p key={message._id}>{message.body}</p>);
 * }
 * ```
 */
import {
  type OptionalRestArgsOrSkip,
  type RequestForQueries,
  useAction as useConvexAction,
  useMutation as useConvexMutation,
  useQueries,
} from "convex/react";
import {
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
  makeFunctionReference,
  type OptionalRestArgs,
} from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import { useCallback, useMemo } from "react";
import { type CallError, callError } from "./internal/clientError.ts";

/** What a finished call gives: the value that the function returned, or a typed error. */
export type CallResult<Reference extends FunctionReference<any>> =
  | { readonly _tag: "Success"; readonly value: FunctionReturnType<Reference> }
  | { readonly _tag: "Failure"; readonly error: CallError<Reference> };

/** The latest result of a query, or `Loading` before the first one. */
export type QueryResult<Reference extends FunctionReference<"query">> =
  | { readonly _tag: "Loading" }
  | CallResult<Reference>;

const loading = { _tag: "Loading" } as const;

/**
 * Subscribe to a query. The component renders again with each new result.
 * Pass `"skip"` as the arguments to not subscribe yet.
 */
export const useQuery = <Reference extends FunctionReference<"query">>(
  reference: Reference,
  ...[args = {}]: OptionalRestArgsOrSkip<Reference>
): QueryResult<Reference> => {
  const path = getFunctionName(reference);
  // `api` gives a new reference and a caller gives new arguments on every
  // render. Only their text says if the subscription changes.
  const key = args === "skip" ? undefined : JSON.stringify(convexToJson(args));
  const queries = useMemo(
    (): RequestForQueries =>
      key === undefined
        ? {}
        : {
            result: {
              query: makeFunctionReference<"query">(path),
              args: jsonToConvex(JSON.parse(key)) as Record<string, Value>,
            },
          },
    [path, key],
  );
  const { result } = useQueries(queries);
  return useMemo(
    (): QueryResult<Reference> =>
      result === undefined
        ? loading
        : result instanceof Error
          ? { _tag: "Failure", error: callError<Reference>(path, result) }
          : { _tag: "Success", value: result },
    [path, result],
  );
};

const settled = <Reference extends FunctionReference<any>>(
  path: string,
  call: Promise<FunctionReturnType<Reference>>,
): Promise<CallResult<Reference>> =>
  call.then(
    (value) => ({ _tag: "Success", value }),
    (cause: unknown) => ({ _tag: "Failure", error: callError<Reference>(path, cause) }),
  );

/** Run a function. The promise never rejects: a failure is a part of the result. */
export type Call<Reference extends FunctionReference<any>> = (
  ...args: OptionalRestArgs<Reference>
) => Promise<CallResult<Reference>>;

/** A function that runs a mutation. It stays the same between renders. */
export const useMutation = <Reference extends FunctionReference<"mutation">>(
  reference: Reference,
): Call<Reference> => {
  const path = getFunctionName(reference);
  const mutate = useConvexMutation(reference);
  return useCallback((...args) => settled<Reference>(path, mutate(...args)), [path, mutate]);
};

/** A function that runs an action. It stays the same between renders. */
export const useAction = <Reference extends FunctionReference<"action">>(
  reference: Reference,
): Call<Reference> => {
  const path = getFunctionName(reference);
  const act = useConvexAction(reference);
  return useCallback((...args) => settled<Reference>(path, act(...args)), [path, act]);
};
