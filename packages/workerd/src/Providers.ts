import * as Provider from "alchemy/Provider";
import { Random, RandomProvider } from "alchemy/Random";
import * as Layer from "effect/Layer";
import { Database, DatabaseProvider } from "./D1/Database.ts";
import { DatabaseMigrations, DatabaseMigrationsProvider } from "./D1/Migrations.ts";
import { WorkerDeployment, WorkerDeploymentProvider } from "./internal/Deployment.ts";
import { Namespace, NamespaceProvider } from "./KV/Namespace.ts";
import { Pool, PoolProvider } from "./Pool.ts";
import { Queue, QueueProvider } from "./Queues/Queue.ts";
import { Bucket, BucketProvider } from "./R2/Bucket.ts";
import { Worker, WorkerProvider } from "./Worker.ts";

/** Service tag bundling every workerd provider. */
export class Providers extends Provider.ProviderCollection<Providers>()("Workerd") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * The workerd providers Layer. workerd has no account and no API: a pool's
 * nodes run on the cloud its pool Layer names, so add that cloud's
 * providers beside these.
 *
 * @example
 * ```ts
 * Alchemy.Stack(
 *   "App",
 *   { providers: Layer.mergeAll(Docker.providers(), Workerd.providers()) },
 *   ...
 * )
 * ```
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Bucket,
      Database,
      DatabaseMigrations,
      Namespace,
      Pool,
      Queue,
      Random,
      Worker,
      WorkerDeployment,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        BucketProvider(),
        DatabaseProvider(),
        DatabaseMigrationsProvider(),
        NamespaceProvider(),
        PoolProvider(),
        QueueProvider(),
        RandomProvider(),
        WorkerProvider(),
        WorkerDeploymentProvider(),
      ),
    ),
    Layer.orDie,
  );
