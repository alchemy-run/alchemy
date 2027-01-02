import * as Convex from "@alchemy.run/convex";
import { type QueryResult, useMutation, useQuery } from "@alchemy.run/convex/React";
import { expect, layer } from "@alchemy.run/test";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { ConvexError } from "convex/values";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { Tally } from "./fixtures/server/Tally.ts";

const api = Convex.api<typeof Tally>();
const full = { _tag: "NothingToAdd", unit: "cup" };

/** What a component gets while it renders, with a client that answers without a deployment. */
const rendered = <A>(use: () => A, client: ConvexReactClient) => {
  const seen: A[] = [];
  const Probe = () => {
    seen.push(use());
    return null;
  };
  renderToString(createElement(ConvexProvider, { client }, createElement(Probe)));
  const [first] = seen;
  if (first === undefined) throw new Error("The component did not render.");
  return first;
};

layer(Layer.empty)("Convex React hooks", (it) => {
  it.effect(
    "a query is loading, then has a value or a typed failure, and a mutation never rejects",
    () =>
      Effect.gen(function* () {
        const client = new ConvexReactClient("http://127.0.0.1:3210");
        const answer = (localQueryResult: () => unknown) =>
          Object.assign(client, {
            watchQuery: () => ({
              localQueryResult,
              onUpdate: () => () => {},
              journal: () => undefined,
            }),
          });
        const total = () => useQuery(api.tally.total, { unit: "cup" });
        type Result = QueryResult<typeof api.tally.total>;
        const loading: Result = { _tag: "Loading" };
        expect(
          rendered(
            total,
            answer(() => undefined),
          ),
        ).toEqual(loading);
        const value = { unit: "cup", total: 2n };
        expect(
          rendered(
            total,
            answer(() => value),
          ),
        ).toEqual({ _tag: "Success", value });
        expect(rendered(() => useQuery(api.tally.total, "skip"), client)).toEqual(loading);
        const failing = (error: Error) =>
          rendered(
            total,
            answer(() => {
              throw error;
            }),
          );
        expect(failing(new ConvexError(full))).toEqual({ _tag: "Failure", error: full });
        expect(failing(new Error("Server Error"))).toMatchObject({
          error: { _tag: "ConvexFunctionError", path: "tally:total", message: "Server Error" },
        });

        const add = (mutation: () => Promise<unknown>) =>
          rendered(() => useMutation(api.tally.add), Object.assign(client, { mutation }));
        const call = { unit: "cup", count: 0n };
        expect(yield* Effect.promise(() => add(async () => null)(call))).toEqual({
          _tag: "Success",
          value: null,
        });
        expect(
          yield* Effect.promise(() => add(() => Promise.reject(new ConvexError(full)))(call)),
        ).toEqual({ _tag: "Failure", error: full });
        yield* Effect.promise(() => client.close());
      }),
    { tags: ["unit", "provider:convex", "local"] },
  );
});
