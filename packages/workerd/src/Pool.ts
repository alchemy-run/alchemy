import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { PoolHost } from "./Host.ts";
import { ADMIN_WORKER } from "./internal/Admin.ts";
import type { Providers } from "./Providers.ts";
import type { WorkerDescription } from "./Worker.ts";

/**
 * A pool Layer, as every host's pool returns it: provide it to a Stack, or
 * to one Worker's Effect, to run Workers on that pool.
 */
export type PoolLayer<R = never> = Layer.Layer<PoolHost, never, R>;

/** Data the Workers a pool hosts bind onto it. */
/** A Worker published to the cluster's bucket, at the version its nodes should serve. */
export interface PoolDeployment {
  name: string;
  version: string;
}

export interface PoolBindingContract {
  workers?: WorkerDescription[];
  deployments?: PoolDeployment[];
}

export interface PoolProps {
  /** The pool's name, used in the names of the services that run it. */
  name: string;
}

export interface PoolAttributes {
  /** The pool's name. */
  name: string;
  /** The Workers the pool's nodes serve, sorted by name. */
  workers: WorkerDescription[];
  /** The Workers published to the cluster's bucket, with the version the nodes serve. */
  deployments: PoolDeployment[];
}

export interface Pool extends Resource<
  "Workerd.Pool",
  PoolProps,
  PoolAttributes,
  PoolBindingContract,
  Providers
> {}

/**
 * The set of Workers one pool hosts, collected from the Workers that were
 * given it. Pool Layers (`WorkerdDocker.SwarmPool`, …) declare one and
 * build their nodes' configuration from it; it owns nothing in the cloud.
 *
 * @internal
 */
export const Pool = Resource<Pool>("Workerd.Pool");

/** Two Workers of a pool were given the same name, or the same port. */
export class PoolWorkerConflict extends Data.TaggedError("Workerd.PoolWorkerConflict")<{
  readonly message: string;
}> {}

export const PoolProvider = () =>
  Provider.succeed(Pool, {
    stables: ["name"],
    reconcile: ({ id, news, bindings }) =>
      Effect.gen(function* () {
        const workers = new Map<string, WorkerDescription>();
        for (const { data } of bindings) {
          for (const worker of data.workers ?? []) workers.set(worker.id, worker);
        }
        const all = [...workers.values()].sort((a, b) => a.name.localeCompare(b.name));
        const reserved = all.find((worker) => worker.name === ADMIN_WORKER);
        if (reserved !== undefined) {
          return yield* new PoolWorkerConflict({
            message:
              `Worker '${reserved.id}' of pool '${id}' is named '${ADMIN_WORKER}', the name of ` +
              `the pool's own admin Worker. Give it another \`name\`.`,
          });
        }
        for (const key of ["name", "port"] as const) {
          const seen = new Map<string | number, WorkerDescription>();
          for (const worker of all) {
            const other = seen.get(worker[key]);
            if (other !== undefined) {
              return yield* new PoolWorkerConflict({
                message:
                  key === "name"
                    ? `Pool '${id}' was given two Workers named '${worker.name}': ` +
                      `'${other.id}' and '${worker.id}'. Give one of them another \`name\`.`
                    : `Workers '${other.id}' and '${worker.id}' of pool '${id}' both listen on ` +
                      `port ${worker.port}. Give one of them another \`port\`.`,
              });
            }
            seen.set(worker[key], worker);
          }
        }
        const deployments = new Map<string, PoolDeployment>();
        for (const { data } of bindings) {
          for (const each of data.deployments ?? []) deployments.set(each.name, each);
        }
        return {
          name: news.name,
          workers: all,
          deployments: [...deployments.values()].sort((a, b) => a.name.localeCompare(b.name)),
        };
      }),
    delete: () => Effect.void,
  });
