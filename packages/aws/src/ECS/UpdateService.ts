import type * as ECS from "@distilled.cloud/aws/ecs";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Service } from "./Service.ts";

export interface UpdateServiceRequest extends Omit<
  ECS.UpdateServiceRequest,
  "service" | "cluster"
> {}

/**
 * Runtime binding for `ecs:UpdateService`.
 *
 * Bind this operation to a `Service` inside a function runtime to get a
 * callable that updates the bound service: roll it onto a task definition
 * revision, force a new deployment, or change its desired count. The service
 * and cluster ARNs are injected automatically and the host is granted
 * `ecs:UpdateService` on the bound service only.
 *
 * It is the release step for a service declared with `rollout: "manual"`:
 * each deploy registers a revision and leaves the service alone, and a job
 * rolls it out when it decides to.
 * ### Rolling Out a Revision
 * **Example:** Roll a Manual Service onto the Latest Revision
 * ```typescript
 * const updateService = yield* AWS.ECS.UpdateService(service);
 *
 * // `revision`: the `latestTaskDefinitionArn` a deploy reported
 * yield* updateService({ taskDefinition: revision });
 * ```
 *
 * **Example:** Restart the Tasks on the Same Revision
 * ```typescript
 * const updateService = yield* AWS.ECS.UpdateService(service);
 *
 * yield* updateService({ forceNewDeployment: true });
 * ```
 *
 * @binding
 */
export interface UpdateService extends Binding.Service<
  UpdateService,
  "AWS.ECS.UpdateService",
  (
    service: Service,
  ) => Effect.Effect<
    (
      request: UpdateServiceRequest,
    ) => Effect.Effect<ECS.UpdateServiceResponse, ECS.UpdateServiceError>
  >
> {}
export const UpdateService = Binding.Service<UpdateService>("AWS.ECS.UpdateService");
