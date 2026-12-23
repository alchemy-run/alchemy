import * as environments from "@distilled.cloud/anthropic/unstable/beta_environments";
import type * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropic, bindAuthToken } from "./AnthropicBindings.ts";
import type { Environment } from "./Environment.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";
import { PollWork, type PollWorkProps, type WorkQueueClient } from "./PollWork.ts";

/**
 * HTTP implementation of {@link PollWork}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const queue = yield* Anthropic.PollWork(Fleet);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.PollWorkHttp))
 * ```
 *
 * @layer
 * @product Environment
 * @provides Anthropic.PollWork
 */
export const PollWorkHttp = Layer.succeed(
  PollWork,
  Effect.fn("Anthropic.PollWork")(function* (environment: Environment, props?: PollWorkProps) {
    const auth = yield* bindAnthropic;
    // The worker endpoints take the environment key, and refuse an API key.
    const asWorker = yield* bindAuthToken(
      `ALCHEMY_ANTHROPIC_ENVIRONMENT_KEY_${environment.LogicalId.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}`,
      props?.environmentKey,
    );
    const environmentId = yield* (
      environment.environmentId as Output.Output<string, never>
    ).asEffect();
    const inEnvironment = <A, E>(
      run: (environment_id: string) => Effect.Effect<A, E, RuntimeContext>,
    ): Effect.Effect<A, E, RuntimeContext> => Effect.flatMap(environmentId, run);
    const client: WorkQueueClient = {
      poll: (options) =>
        inEnvironment((environment_id) =>
          auth
            .authorize(
              asWorker.effect(
                environments.pollWork({
                  environment_id,
                  block_ms: options?.blockMs,
                  reclaim_older_than_ms: options?.reclaimOlderThanMs,
                  anthropicWorkerID: options?.workerId,
                  anthropicBeta: MANAGED_AGENTS_BETA,
                }),
              ),
            )
            .pipe(Effect.map((work) => work ?? undefined)),
        ),
      acknowledge: (workId) =>
        inEnvironment((environment_id) =>
          auth.authorize(
            asWorker.effect(
              environments.acknowledgeWork({
                environment_id,
                work_id: workId,
                anthropicBeta: MANAGED_AGENTS_BETA,
              }),
            ),
          ),
        ),
      heartbeat: (workId, options) =>
        inEnvironment((environment_id) =>
          auth.authorize(
            asWorker.effect(
              environments.recordHeartbeat({
                environment_id,
                work_id: workId,
                desired_ttl_seconds: options?.desiredTtlSeconds,
                expected_last_heartbeat: options?.expectedLastHeartbeat,
                anthropicBeta: MANAGED_AGENTS_BETA,
              }),
            ),
          ),
        ),
      stop: (workId, options) =>
        inEnvironment((environment_id) =>
          auth.authorize(
            environments.stopWork({
              environment_id,
              work_id: workId,
              force: options?.force,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          ),
        ),
      update: (workId, metadata) =>
        inEnvironment((environment_id) =>
          auth.authorize(
            environments.updateWork({
              environment_id,
              work_id: workId,
              metadata,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          ),
        ),
      get: (workId) =>
        inEnvironment((environment_id) =>
          auth
            .authorize(
              environments.getWork({
                environment_id,
                work_id: workId,
                anthropicBeta: MANAGED_AGENTS_BETA,
              }),
            )
            .pipe(
              Effect.map((work): environments.BetaSelfHostedWork | undefined => work),
              Effect.catchTag("NotFound", () => Effect.undefined),
            ),
        ),
      list: () =>
        Stream.unwrap(
          Effect.map(environmentId, (environment_id) =>
            auth.authorizeStream(
              asWorker.stream(
                environments.listWork.items({ environment_id, anthropicBeta: MANAGED_AGENTS_BETA }),
              ),
            ),
          ),
        ),
      stats: () =>
        inEnvironment((environment_id) =>
          auth.authorize(
            environments.getEnvironmentStats({
              environment_id,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          ),
        ),
    };
    return client;
  }),
);
