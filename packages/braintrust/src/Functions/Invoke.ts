import * as Functions from "@distilled.cloud/braintrust/functions";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Function as BraintrustFunction } from "../Function.ts";

export type InvokeFunctionRequest = Omit<Functions.CreateFunctionInvokeRequest, "function_id">;

/**
 * Runtime capability to invoke a bound Braintrust {@link Function}.
 *
 * ### Invoking a Braintrust Function from a runtime
 * ```typescript
 * const invoke = yield* Braintrust.Functions.Invoke(fn);
 * const result = yield* invoke({ input: "Hello, world!" });
 * ```
 *
 * @binding
 * @product Functions
 */
export interface Invoke extends Binding.Service<
  Invoke,
  "Braintrust.Functions.Invoke",
  (
    fn: BraintrustFunction,
  ) => Effect.Effect<
    (
      request?: InvokeFunctionRequest,
    ) => Effect.Effect<
      Functions.CreateFunctionInvokeResponse,
      Functions.CreateFunctionInvokeError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Invoke = Binding.Service<Invoke>("Braintrust.Functions.Invoke");

export const InvokeHttp = Layer.effect(
  Invoke,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (fn: BraintrustFunction) {
      const functionId = yield* fn.id.asEffect();
      return (request: InvokeFunctionRequest = {}) =>
        Effect.gen(function* () {
          const function_id = yield* functionId;
          return yield* auth.authorize(Functions.createFunctionInvoke({ ...request, function_id }));
        });
    });
  }),
);
