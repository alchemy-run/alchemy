import * as runs from "@distilled.cloud/anthropic/unstable/beta_deployment_runs";
import * as deployments from "@distilled.cloud/anthropic/unstable/beta_deployments";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropic } from "./AnthropicBindings.ts";
import type { Deployment } from "./Deployment.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";
import { RunDeployment, type DeploymentRunsClient } from "./RunDeployment.ts";

/**
 * HTTP implementation of {@link RunDeployment}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const triage = yield* Anthropic.RunDeployment(NightlyTriage);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.RunDeploymentHttp))
 * ```
 *
 * @layer
 * @product Deployment
 * @provides Anthropic.RunDeployment
 */
export const RunDeploymentHttp = Layer.succeed(
  RunDeployment,
  Effect.fn("Anthropic.RunDeployment")(function* (deployment: Deployment) {
    const auth = yield* bindAnthropic;
    const deploymentId = yield* (
      deployment.deploymentId as Output.Output<string, never>
    ).asEffect();
    const client: DeploymentRunsClient = {
      run: () =>
        Effect.flatMap(deploymentId, (deployment_id) =>
          auth.authorize(
            deployments.runDeploymentNow({ deployment_id, anthropicBeta: MANAGED_AGENTS_BETA }),
          ),
        ),
      get: (runId) =>
        auth
          .authorize(
            runs.getDeploymentRun({ deployment_run_id: runId, anthropicBeta: MANAGED_AGENTS_BETA }),
          )
          .pipe(
            Effect.map((run): runs.BetaManagedAgentsDeploymentRun | undefined => run),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      list: (options) =>
        Stream.unwrap(
          Effect.map(deploymentId, (deployment_id) =>
            auth.authorizeStream(
              runs.listDeploymentRuns.items({
                ...options,
                deployment_id,
                anthropicBeta: MANAGED_AGENTS_BETA,
              }),
            ),
          ),
        ),
    };
    return client;
  }),
);
