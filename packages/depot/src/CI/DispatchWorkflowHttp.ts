import * as Api from "@distilled.cloud/depot/ci";
import { none } from "@distilled.cloud/depot/Retry";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { bindString } from "../internal/bind-string.ts";
import { DispatchWorkflow, type DispatchWorkflowRequest } from "./DispatchWorkflow.ts";

/**
 * HTTP implementation of the workflow dispatch binding. Provide Depot
 * credentials from the host's secret store, for example via `CredentialsFromEnv`.
 */
export const DispatchWorkflowHttp = Layer.effect(
  DispatchWorkflow,
  Effect.gen(function* () {
    const dispatch = yield* Api.dispatchWorkflow;
    return (repository: string | Output<string, RuntimeContext>) =>
      bindString(repository).pipe(
        Effect.map(
          (repo) => (request: DispatchWorkflowRequest) =>
            repo.pipe(
              Effect.flatMap((repo) =>
                dispatch({
                  repo,
                  workflow: request.workflow,
                  ref: request.ref,
                  inputs: request.inputs,
                }).pipe(none),
              ),
            ),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
