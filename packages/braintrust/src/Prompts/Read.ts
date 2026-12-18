import * as Prompts from "@distilled.cloud/braintrust/prompts";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { ProjectReference } from "../Project.ts";

/** The prompt Braintrust returned is not the one requested, or belongs to another project. */
export class PromptMismatch extends Data.TaggedError("PromptMismatch")<{
  readonly projectId: string;
  readonly promptId: string;
}> {}

/** Fetch a prompt by ID and check that it is that prompt, in that project. */
export const getProjectPrompt = Effect.fnUntraced(function* (
  projectId: string,
  request: Prompts.GetPromptByPromptIdRequest,
) {
  const prompt = yield* Prompts.getPromptByPromptId(request);
  if (prompt.project_id !== projectId || prompt.id !== request.prompt_id) {
    return yield* new PromptMismatch({ projectId, promptId: request.prompt_id });
  }
  return prompt;
});

/** The prompt reads of one project. */
export interface PromptReader {
  /**
   * Read a prompt by ID, at a `version` or the version an `environment`
   * assigns, or else its latest. Fails with `PromptMismatch` when the prompt
   * is not in the project.
   */
  readonly get: (
    request: Prompts.GetPromptByPromptIdRequest,
  ) => Effect.Effect<
    Prompts.Prompt,
    Prompts.GetPromptByPromptIdError | PromptMismatch | Cause.TimeoutError,
    RuntimeContext
  >;
}

/**
 * Read a Braintrust project's prompts from a deployed Worker or Function.
 *
 * To read a prompt once, at deploy, and hand the runtime its value instead,
 * use `Braintrust.Prompts.resolve`.
 *
 * ### Reading a prompt at runtime
 * **Example:** The version the production environment assigns
 * ```typescript
 * const prompts = yield* Braintrust.Prompts.Read(Braintrust.Project.external(projectId));
 * const prompt = yield* prompts.get({ prompt_id: promptId, environment: "production" });
 * ```
 *
 * @binding
 * @product Prompts
 */
export interface Read extends Binding.Service<
  Read,
  "Braintrust.Prompts.Read",
  (project: ProjectReference) => Effect.Effect<PromptReader>
> {}
export const Read = Binding.Service<Read>("Braintrust.Prompts.Read");

export const ReadHttp = Layer.effect(
  Read,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    return Effect.fn(function* (project: ProjectReference) {
      const projectId = yield* project.id.asEffect();
      return {
        get: Effect.fnUntraced(function* (request: Prompts.GetPromptByPromptIdRequest) {
          return yield* auth.authorize(getProjectPrompt(yield* projectId, request));
        }),
      } satisfies PromptReader;
    });
  }),
);
