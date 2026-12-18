import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { ProjectReference } from "../Project.ts";

export type FetchProjectLogsRequest = Omit<Logs.CreateProjectLogFetchRequest, "project_id">;

/**
 * Runtime capability to fetch log/trace events from a bound Braintrust {@link Project}.
 *
 * @binding
 * @product Logs
 */
export interface Fetch extends Binding.Service<
  Fetch,
  "Braintrust.Logs.Fetch",
  (
    project: ProjectReference,
  ) => Effect.Effect<
    (
      request?: FetchProjectLogsRequest,
    ) => Effect.Effect<
      Logs.FetchProjectLogsEventsResponse,
      Logs.CreateProjectLogFetchError | Cause.TimeoutError,
      RuntimeContext
    >
  >
> {}
export const Fetch = Binding.Service<Fetch>("Braintrust.Logs.Fetch");

export const FetchHttp = Layer.effect(
  Fetch,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: ProjectReference) {
      const projectId = yield* project.id.asEffect();
      return (request: FetchProjectLogsRequest = {}) =>
        Effect.gen(function* () {
          const project_id = yield* projectId;
          return yield* auth.authorize(Logs.createProjectLogFetch({ ...request, project_id }));
        });
    });
  }),
);
