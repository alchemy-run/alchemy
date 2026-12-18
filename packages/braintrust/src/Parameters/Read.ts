import * as Functions from "@distilled.cloud/braintrust/functions";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { ProjectReference } from "../Project.ts";

/** Braintrust returned more than one record for the slug, or one that is not this project's Parameters. */
export class ParametersMismatch extends Data.TaggedError("ParametersMismatch")<{
  readonly projectId: string;
  readonly slug: string;
}> {}

/** A Parameters object's values, at the version read. */
export interface Parameters {
  readonly id: string;
  /** The transaction ID of the version read. */
  readonly version: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** The Parameters reads of one project. */
export interface ParametersReader {
  /** Read a Parameters object by slug. `undefined` only when the project has none with that slug. */
  readonly get: (
    slug: string,
  ) => Effect.Effect<
    Parameters | undefined,
    Functions.GetFunctionError | ParametersMismatch | Cause.TimeoutError,
    RuntimeContext
  >;
}

/**
 * Read a Braintrust project's Parameters objects from a deployed Worker or
 * Function.
 *
 * ### Reading parameters at runtime
 * **Example:** Read an agent's tuning values
 * ```typescript
 * const parameters = yield* Braintrust.Parameters.Read(Braintrust.Project.external(projectId));
 * const tuning = yield* parameters.get("agent-tuning");
 * ```
 *
 * @binding
 * @product Parameters
 */
export interface Read extends Binding.Service<
  Read,
  "Braintrust.Parameters.Read",
  (project: ProjectReference) => Effect.Effect<ParametersReader>
> {}
export const Read = Binding.Service<Read>("Braintrust.Parameters.Read");

export const ReadHttp = Layer.effect(
  Read,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: ProjectReference) {
      const projectId = yield* project.id.asEffect();
      return {
        get: Effect.fnUntraced(function* (slug: string) {
          const project_id = yield* projectId;
          const { objects } = yield* auth.authorize(Functions.getFunction({ project_id, slug }));
          const [row, ...rest] = objects;
          if (row === undefined) return undefined;
          if (
            rest.length > 0 ||
            row.project_id !== project_id ||
            row.slug !== slug ||
            row.function_data.type !== "parameters"
          ) {
            return yield* new ParametersMismatch({ projectId: project_id, slug });
          }
          return { id: row.id, version: row._xact_id, data: row.function_data.data };
        }),
      } satisfies ParametersReader;
    });
  }),
);
