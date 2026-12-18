import * as CrossObject from "@distilled.cloud/braintrust/cross_object";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";

/**
 * Runtime capability to insert events across multiple Braintrust objects
 * (project logs, experiments, datasets) in a single batched request.
 *
 * @binding
 * @product CrossObject
 */
export interface Insert extends Binding.Service<
  Insert,
  "Braintrust.CrossObject.Insert",
  () => Effect.Effect<
    (
      request: CrossObject.PostCrossObjectInsertRequest,
    ) => Effect.Effect<
      CrossObject.CrossObjectInsertResponse,
      CrossObject.PostCrossObjectInsertError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Insert = Binding.Service<Insert>("Braintrust.CrossObject.Insert");

export const InsertHttp = Layer.effect(
  Insert,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* () {
      return (request: CrossObject.PostCrossObjectInsertRequest) =>
        auth.authorize(CrossObject.postCrossObjectInsert(request));
    });
  }),
);
