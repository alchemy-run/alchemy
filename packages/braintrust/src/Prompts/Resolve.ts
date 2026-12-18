import type { Credentials } from "@distilled.cloud/braintrust/Credentials";
import type * as Prompts from "@distilled.cloud/braintrust/prompts";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type { ProjectReference } from "../Project.ts";
import { getProjectPrompt, type PromptMismatch } from "./Read.ts";

/** A prompt to read at deploy: its ID, and a `version` or an `environment`. */
export interface ResolvePromptRequest extends Prompts.GetPromptByPromptIdRequest {
  /** The project the prompt must belong to. */
  readonly project_id: string;
}

/**
 * Read a prompt at deploy with the deploy credential. Use it through
 * {@link resolve}, which waits for the project and prompt IDs.
 *
 * @binding
 * @product Prompts
 */
export interface Resolve extends Binding.Service<
  Resolve,
  "Braintrust.Prompts.Resolve",
  (
    request: ResolvePromptRequest,
  ) => Effect.Effect<
    () => Effect.Effect<Prompts.Prompt, Prompts.GetPromptByPromptIdError | PromptMismatch>
  >
> {}
export const Resolve = Binding.Service<Resolve>("Braintrust.Prompts.Resolve");

/** Registered by `Braintrust.providers()`: reads with the stack's deploy credential. */
export const ResolveHttp = Layer.effect(
  Resolve,
  Effect.gen(function* () {
    const context = yield* Effect.context<Credentials | HttpClient.HttpClient>();
    return Effect.fn(function* ({ project_id, ...request }: ResolvePromptRequest) {
      return () => getProjectPrompt(project_id, request).pipe(Effect.provide(context));
    });
  }),
);

/**
 * Read a prompt at deploy, as an Output: a data source. The deploy fails when
 * the prompt is missing or belongs to another project, and the runtime gets
 * the prompt without a Braintrust credential of its own.
 *
 * ### Resolving a prompt at deploy
 * **Example:** Pin the production version into a Worker
 * ```typescript
 * // inside the Worker's Effect
 * const project = Braintrust.Project.external(projectId);
 * const readPrompt = yield* Output.named(
 *   Braintrust.Prompts.resolve(project, {
 *     prompt_id: promptId,
 *     environment: "production",
 *   }).pipe(Output.map((prompt) => prompt.prompt_data)),
 *   "SYSTEM_PROMPT",
 * ).asEffect();
 * // at runtime: the value read at deploy, with no Braintrust call
 * const promptData = yield* readPrompt;
 * ```
 *
 * Bind a derived Output under a name of its own with `Output.named`, as
 * above: its default binding key is built from the mapping function's source,
 * which differs between the deploy and the bundled runtime.
 *
 * @primitive
 * @product Prompts
 */
export const resolve = (
  project: ProjectReference,
  request: {
    readonly prompt_id: string | Output.Output<string>;
    readonly version?: string | Output.Output<string>;
    readonly environment?: string | Output.Output<string>;
  },
) =>
  Output.all(
    Output.asOutput(project.id),
    Output.asOutput(request.prompt_id),
    Output.asOutput(request.version),
    Output.asOutput(request.environment),
  ).pipe(
    Output.flatMap(([project_id, prompt_id, version, environment]) =>
      Resolve.execute({ project_id, prompt_id, version, environment }),
    ),
  );
