import * as Api from "@distilled.cloud/depot/ci";
import { none } from "@distilled.cloud/depot/Retry";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { DispatchWorkflow, type DispatchWorkflowRequest } from "./DispatchWorkflow.ts";

/**
 * HTTP implementation of the workflow dispatch binding. Provide Depot
 * credentials from the host's secret store, for example via `CredentialsFromEnv`.
 */
export const DispatchWorkflowHttp = Layer.effect(
  DispatchWorkflow,
  Effect.gen(function* () {
    const dispatch = yield* Api.dispatchWorkflow;
    return (repo: string) =>
      Effect.succeed((request: DispatchWorkflowRequest) =>
        RuntimeContext.pipe(
          Effect.andThen(
            dispatch({
              repo,
              workflow: request.workflow,
              ref: request.ref,
              inputs: request.inputs,
            }).pipe(none),
          ),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
