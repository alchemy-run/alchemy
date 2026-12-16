import type { Input } from "alchemy/Input";
import { CurrentChain } from "alchemy/Namespace";
import { runProcess } from "alchemy/Runtime/Bootstrap";
import { Stack } from "alchemy/Stack";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import { type Application, applicationFromEnv, type LaunchOptions, launch } from "./Application.ts";

export interface PoolProps {
  /** The connection as seen by the workers, which may use a private hostname. */
  readonly application: { readonly [K in keyof Application]: Input<Required<Application>[K]> };
  /** Workers recover executions from their own application version. */
  readonly version: Input<string>;
  /** Number of distinct worker processes to deploy. Defaults to one. */
  readonly replicas?: number;
}

export interface Worker {
  /** Use this as the logical id of the resource running this worker. */
  readonly id: string;
  /** Pass these variables to the process that calls `runWorker`. */
  readonly environment: {
    readonly DBOS_APPLICATION_NAME: Input<string>;
    readonly DBOS_APPLICATION_VERSION: Input<string>;
    readonly DBOS_EXECUTOR_ID: string;
    readonly DBOS_SYSTEM_DATABASE_URL: Input<Application["systemDatabaseUrl"]>;
    readonly DBOS_SYSTEM_DATABASE_SCHEMA?: Input<string>;
  };
}

/**
 * Deploy one resource per DBOS executor. A slot keeps its identity across
 * restarts and scale-ups so DBOS can recover that executor's pending work.
 * Run exactly one process per slot, stopping it before starting its replacement.
 * Drain a slot before removing it or changing its application version.
 *
 * **Example:** Run two workers on Docker
 * ```typescript
 * yield* DBOS.Pool("Orders", { application, version: "v1", replicas: 2 },
 *   ({ id, environment }) => Docker.Container(id, {
 *     image: "ghcr.io/acme/orders:v1",
 *     environment,
 *     start: true,
 *     stopTimeout: "20 seconds",
 *   }),
 * );
 * ```
 *
 * @primitive
 */
export const Pool = <A, E, R>(
  id: string,
  { application, version, replicas = 1 }: PoolProps,
  deploy: (worker: Worker) => Effect.Effect<A, E, R>,
): Effect.Effect<A[], E, Stack | R> =>
  Effect.gen(function* () {
    if (!Number.isSafeInteger(replicas) || replicas < 0)
      return yield* Effect.die(new Error("DBOS.Pool replicas must be a non-negative integer"));
    const stack = yield* Stack;
    const prefix = [stack.name, stack.stage, ...(yield* CurrentChain), id]
      .map(encodeURIComponent)
      .join("/");
    return yield* Effect.forEach(Array.from({ length: replicas }), (_, index) =>
      deploy({
        id: `${id}-${index}`,
        environment: {
          DBOS_APPLICATION_NAME: application.name,
          DBOS_APPLICATION_VERSION: version,
          DBOS_EXECUTOR_ID: `${prefix}/${index}`,
          DBOS_SYSTEM_DATABASE_URL: application.systemDatabaseUrl,
          ...(application.systemDatabaseSchemaName === undefined
            ? {}
            : { DBOS_SYSTEM_DATABASE_SCHEMA: application.systemDatabaseSchemaName }),
        },
      }),
    );
  });

/**
 * Node entrypoint for a worker in a DBOS pool. Register the same handlers on
 * every worker. SIGTERM or SIGINT closes the scope, draining DBOS before
 * releasing the services acquired by the worker. For managed services,
 * pass a Layer so its dependencies live for the duration of the worker.
 *
 * **Example:** Start a worker with a Durable Object
 * ```typescript
 * await DBOS.runWorker(Layer.effectDiscard(Counter).pipe(Layer.provide(DBOS.layerObjectHost("App"))));
 * ```
 *
 * @primitive
 */
export const runWorker = <E>(
  register: Effect.Effect<unknown, E, Scope.Scope> | Layer.Layer<never, E>,
  options?: Omit<
    LaunchOptions,
    "executorID" | "applicationVersion" | "workflowCompletionTimeoutMS"
  >,
): Promise<void> =>
  runProcess(
    "DBOS worker",
    Effect.gen(function* () {
      const application = yield* applicationFromEnv;
      const applicationVersion = yield* Config.String("DBOS_APPLICATION_VERSION");
      const executorID = yield* Config.String("DBOS_EXECUTOR_ID").pipe(Config.option);
      yield* Effect.isEffect(register) ? register : Layer.build(register);
      yield* launch(application, {
        ...options,
        applicationVersion,
        executorID: Option.getOrUndefined(executorID),
      });
      return yield* Effect.never;
    }).pipe(Effect.scoped),
    { managedHttpShutdownTimeoutMs: 15_000 },
  );
