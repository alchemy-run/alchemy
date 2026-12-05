/**
 * Run Effect Cluster on a process and PostgreSQL database that your app manages.
 *
 * @module
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bootstrap as bootstrapRunner } from "./internal/Bootstrap.ts";
import { HasNoPool } from "./internal/HostedRuntime.ts";
import { PoolHost } from "./internal/PoolHostService.ts";
import type { PoolLayer } from "./Pool.ts";

export { GATEWAY_PORT, RUNNER_PORT } from "./internal/Gateway.ts";

/** The pool for entities and object hosts that run in this standalone process. */
export const pool: PoolLayer = Layer.succeed(PoolHost, {
  host: (self) =>
    globalThis.__ALCHEMY_RUNTIME__
      ? self.registerPool(() => Effect.void)
      : Effect.die(
          new HasNoPool({
            message: `Standalone pool for '${self.LogicalId}' must run in a Cluster runner.`,
          }),
        ),
  deployExternal: ({ type }) =>
    Effect.die(
      new HasNoPool({
        message: `The standalone pool cannot deploy external program '${type}'.`,
      }),
    ),
});

/** An exported Cluster class or a Layer that registers entities on the runner. */
export interface RunnerEntrypoint {
  readonly name: string;
  readonly value: unknown;
}

/**
 * Start a standalone runner and its gateway. Set `ALCHEMY_STACK_NAME`, `ALCHEMY_STAGE`
 * and `CLUSTER_DATABASE_URL` in the process environment before calling this.
 */
export const bootstrap = (entrypoints: ReadonlyArray<RunnerEntrypoint>): Promise<void> => {
  Object.assign(globalThis, { __ALCHEMY_RUNTIME__: true });
  return bootstrapRunner(entrypoints);
};
