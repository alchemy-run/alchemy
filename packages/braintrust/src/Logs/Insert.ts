import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { Project } from "../Project.ts";

export type InsertProjectLogsRequest = Omit<Logs.CreateProjectLogInsertRequest, "project_id">;

/**
 * Runtime capability to insert log/trace events into a bound Braintrust {@link Project}.
 *
 * ### Logging traces from a runtime
 * ```typescript
 * const log = yield* Braintrust.Logs.Insert(project);
 * yield* log({
 *   events: [{ input: "hello", output: "world" }],
 * });
 * ```
 *
 * @binding
 * @product Logs
 */
export interface Insert extends Binding.Service<
  Insert,
  "Braintrust.Logs.Insert",
  (
    project: Project,
  ) => Effect.Effect<
    (
      request: InsertProjectLogsRequest,
    ) => Effect.Effect<Logs.InsertEventsResponse, Logs.CreateProjectLogInsertError, RuntimeContext>
  >
> {}
export const Insert = Binding.Service<Insert>("Braintrust.Logs.Insert");

export const InsertHttp = Layer.effect(
  Insert,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: Project) {
      const projectId = yield* project.id.asEffect();
      return (request: InsertProjectLogsRequest) =>
        Effect.gen(function* () {
          const project_id = yield* projectId;
          return yield* auth.authorize(Logs.createProjectLogInsert({ ...request, project_id }));
        });
    });
  }),
);
