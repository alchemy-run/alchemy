import type * as runs from "@distilled.cloud/anthropic/unstable/beta_deployment_runs";
import type * as deployments from "@distilled.cloud/anthropic/unstable/beta_deployments";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Deployment } from "./Deployment.ts";

/** One run of a deployment: what triggered it, the session it started, and any error. */
export type DeploymentRun = runs.BetaManagedAgentsDeploymentRun;

/** Which runs to list. */
export type ListDeploymentRunsOptions = Pick<
  runs.ListDeploymentRunsRequest,
  | "trigger_type"
  | "has_error"
  | "created_at_gte_"
  | "created_at_lte_"
  | "created_at_gt_"
  | "created_at_lt_"
>;

/** Run one deployment on demand, and read its runs. */
export interface DeploymentRunsClient {
  /**
   * Starts a run now, outside the deployment's schedule. Each run starts a
   * billed session.
   */
  run(): Effect.Effect<DeploymentRun, deployments.RunDeploymentNowError, RuntimeContext>;
  /** The run with this id, or `undefined`. */
  get(
    runId: string,
  ): Effect.Effect<DeploymentRun | undefined, runs.GetDeploymentRunError, RuntimeContext>;
  /** The deployment's runs, newest first, read page by page as the stream is pulled. */
  list(
    options?: ListDeploymentRunsOptions,
  ): Stream.Stream<DeploymentRun, runs.ListDeploymentRunsError, RuntimeContext>;
}

/**
 * Run a {@link Deployment} on demand from your own code, and read its runs:
 * a "run now" button, a webhook that triggers the agent, or a page that
 * shows whether last night's run failed.
 *
 * Each run starts a session of the deployment's agent, billed like any
 * other session.
 *
 * Pausing is configuration, not a run-time action: set `paused` on the
 * {@link Deployment}.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Running a deployment now
 * **Example:** Trigger the nightly triage from a webhook
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const triage = yield* Anthropic.RunDeployment(NightlyTriage);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const run = yield* triage.run();
 *         return yield* HttpServerResponse.json({ runId: run.id, sessionId: run.session_id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.RunDeploymentHttp)),
 * ) {}
 * ```
 *
 * ### Reading runs
 * **Example:** The runs that failed
 * ```typescript
 * const failed = yield* triage.list({ has_error: true }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Deployment
 */
export interface RunDeployment extends Binding.Service<
  RunDeployment,
  "Anthropic.RunDeployment",
  (deployment: Deployment) => Effect.Effect<DeploymentRunsClient>
> {}

export const RunDeployment = Binding.Service<RunDeployment>("Anthropic.RunDeployment");
