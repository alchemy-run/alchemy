/**
 * The `config.capnp` a pool's nodes serve: every Worker the pool hosts as a
 * service with a socket of its own, and the workerd Workers bundled in the
 * binary that implement KV, R2, D1, Queues, Workflows, cron triggers and
 * rate limits for it. The service layout follows workerd's own translation
 * of a Wrangler configuration (`src/workerd/server/cli/wrangler.rs`), so a
 * Worker's data is where `workerd serve wrangler.json` would keep it.
 *
 * @internal
 */
import type { QueueConsumer, WorkerBinding, WorkflowSettings } from "../WorkerBinding.ts";
import * as Capnp from "./Capnp.ts";

/** A module of a Worker's bundle, as a file beside the config. */
export interface WorkerModule {
  /** The name other modules import it by. */
  readonly name: string;
  readonly type: "esModule" | "commonJsModule" | "text" | "data" | "wasm" | "json";
  /** Path relative to the config file. */
  readonly path: string;
}

/** One Worker, as a pool's configuration describes it. */
export interface WorkerSpec {
  /** The Worker's name: its service name, and the prefix of its storage keys. */
  readonly name: string;
  /** The port its HTTP socket listens on. */
  readonly port: number;
  readonly compatibilityDate: string;
  readonly compatibilityFlags: ReadonlyArray<string>;
  /** The first module is the entry. */
  readonly modules: ReadonlyArray<WorkerModule>;
  readonly bindings: ReadonlyArray<WorkerBinding>;
  /** The Durable Object classes the Worker hosts. */
  readonly durableObjects: ReadonlyArray<{ readonly className: string; readonly sqlite: boolean }>;
  readonly crons: ReadonlyArray<string>;
  /** Services that receive the Worker's events once an invocation ends. */
  readonly tails?: ReadonlyArray<string> | undefined;
  /** Services that receive the Worker's events as they happen. */
  readonly streamingTails?: ReadonlyArray<string> | undefined;
  /** The service the Worker's outbound requests go to, if not the internet. */
  readonly outbound?: string | undefined;
  readonly queueConsumers: ReadonlyArray<QueueConsumer>;
  readonly workflows: ReadonlyArray<WorkflowSettings>;
  /**
   * The Worker's own service is published to the cluster's bucket as a
   * named deployment: the pool's configuration keeps its socket and the
   * services beside it, and leaves the Worker itself out.
   */
  readonly deployment?: boolean | undefined;
  /** Static assets, in a directory beside the config. */
  readonly assets?:
    | {
        /** Path relative to the config file. */
        readonly directory: string;
        /** The `assets` settings workerd's assets service takes, as JSON. */
        readonly config: Record<string, unknown>;
      }
    | undefined;
}

export interface PoolConfigOptions {
  /** The directory every service keeps its state under. */
  readonly dataDir: string;
  /**
   * The pool's nodes form a cluster: Durable Objects, and the services
   * built on them, replicate to the cluster's bucket.
   */
  readonly clustered: boolean;
  /**
   * Serve the Workers' sockets over TLS, with this certificate chain and
   * the private key the node reads from this environment variable. A
   * socket named in `plain` stays plain HTTP.
   */
  readonly tls?:
    | {
        readonly certificate: string;
        readonly privateKeyVariable: string;
        readonly plain: ReadonlyArray<string>;
      }
    | undefined;
}

/** The disk service a cluster keeps Durable Objects on. workerd requires this name. */
const CLUSTER_STORAGE = "do-storage";

/** The compatibility date workerd's own bundled Workers are written for. */
const BUNDLED_DATE = "2026-01-01";

const PRESERVE_NON_RETRYABLE = "workflows_preserve_non_retryable_error_message";

/** The class workerd's Workflows engine keeps a Workflow's instances under. */
const workflowNamespaceKey = (name: string) => `miniflare-workflows-${name}`;

type Service = { readonly [field: string]: Capnp.Value | undefined };

const json = (value: unknown) => JSON.stringify(value);

const disk = (name: string, path: string): Service => ({
  name,
  disk: { path, writable: true },
});

/** A Worker that is one of the modules bundled in the workerd binary. */
const bundled = (options: {
  readonly name: string;
  readonly module: string;
  readonly flags?: ReadonlyArray<string>;
  /** A SQLite-backed class of the module, and the binding it reads it from. */
  readonly class?: readonly [binding: string, className: string];
  /** The disk its objects are stored on. */
  readonly storage?: string;
  readonly bindings?: ReadonlyArray<Capnp.Value>;
}): Service => ({
  name: options.name,
  worker: {
    modules: [{ name: options.module, bundled: `/workerd/${options.module}` }],
    compatibilityDate: BUNDLED_DATE,
    compatibilityFlags: options.flags === undefined ? undefined : [...options.flags],
    durableObjectNamespaces:
      options.class === undefined
        ? undefined
        : [{ className: options.class[1], uniqueKey: options.class[1], enableSql: true }],
    durableObjectStorage:
      options.storage === undefined ? undefined : { localDisk: options.storage },
    bindings: [
      ...(options.class === undefined
        ? []
        : [{ name: options.class[0], durableObjectNamespace: options.class[1] }]),
      ...(options.bindings ?? []),
    ],
  },
});

const moduleOf = (module: WorkerModule): Capnp.Value => ({
  name: module.name,
  [module.type]: Capnp.embed(module.path),
});

const bindingOf = (worker: WorkerSpec, binding: WorkerBinding): Capnp.Value => {
  const service = (name: string, props: Record<string, unknown>) => ({
    name,
    props: { json: json(props) },
  });
  switch (binding.type) {
    case "plain_text":
      return { name: binding.name, text: binding.text };
    case "secret_text":
      // Read from the node's environment when it starts: the value is
      // never written to the configuration, or to the image built from it.
      return { name: binding.name, fromEnvironment: secretVariable(worker.name, binding.name) };
    case "json":
      return { name: binding.name, json: json(binding.json) };
    case "durable_object_namespace":
      return {
        name: binding.name,
        durableObjectNamespace: {
          className: binding.className,
          serviceName: binding.scriptName,
        },
      };
    case "kv_namespace":
      return { name: binding.name, kvNamespace: service(KV, { namespace: binding.namespace }) };
    case "r2_bucket":
      return { name: binding.name, r2Bucket: service(R2, { bucket: binding.bucket }) };
    case "queue":
      return { name: binding.name, queue: service(QUEUES, { queue: binding.queue }) };
    case "d1":
      return {
        name: binding.name,
        wrapped: {
          moduleName: "cloudflare-internal:d1-api",
          innerBindings: [
            { name: "fetcher", service: service(D1, { database: binding.database }) },
          ],
        },
      };
    case "workflow":
      return {
        name: binding.name,
        wrapped: {
          moduleName: "cloudflare-internal:workflows-api",
          innerBindings: [
            {
              name: "fetcher",
              service: {
                ...service(`${worker.name}-workflows`, { workflow: binding.workflowName }),
                entrypoint: "WorkflowBinding",
              },
            },
          ],
        },
      };
    case "analytics_engine":
      return { name: binding.name, analyticsEngine: binding.service };
    case "hyperdrive":
      return {
        name: binding.name,
        hyperdrive: {
          designator: `${worker.name}-hyperdrive-${binding.name.toLowerCase()}`,
          database: binding.database,
          user: binding.user,
          // The node fills it in from its environment as it starts.
          password: Capnp.fromNodeEnvironment(secretVariable(worker.name, binding.passwordBinding)),
          scheme: binding.scheme,
        },
      };
    case "memory_cache":
      return {
        name: binding.name,
        memoryCache: {
          id: binding.id,
          limits: {
            maxKeys: binding.maxKeys,
            maxValueSize: binding.maxValueSize,
            maxTotalValueSize: binding.maxTotalValueSize,
          },
        },
      };
    case "ratelimit":
      return {
        name: binding.name,
        service: {
          ...service(RATELIMIT, {
            namespace: binding.namespace,
            limit: binding.limit,
            period: binding.period,
          }),
          entrypoint: "RateLimit",
        },
      };
    case "service":
      return {
        name: binding.name,
        service: {
          name: binding.service,
          entrypoint: binding.entrypoint,
          props: binding.props === undefined ? undefined : { json: json(binding.props) },
        },
      };
    case "worker_loader":
      return { name: binding.name, workerLoader: { id: binding.id } };
    case "assets":
      return {
        name: binding.name,
        service: { name: `${worker.name}-assets`, entrypoint: "AssetWorker" },
      };
  }
};

/**
 * The environment variable a node reads a Worker's secret from:
 * `WORKERD_SECRET_<WORKER>_<NAME>`, upper-cased, with every character but
 * letters and digits as `_`.
 */
export const secretVariable = (worker: string, name: string) =>
  `WORKERD_SECRET_${`${worker}_${name}`.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

// The services every Worker of a pool shares. A KV namespace, a bucket, a
// database or a queue is the same one whichever Worker binds it, so each
// kind has one service for the pool. The names carry a `:`, which a Worker's
// name (a DNS label) never does.
const KV = "workerd:kv";
const R2 = "workerd:r2";
const D1 = "workerd:d1";
const QUEUES = "workerd:queues";
const CRON = "workerd:cron";
const RATELIMIT = "workerd:ratelimit";

const has = (workers: ReadonlyArray<WorkerSpec>, type: WorkerBinding["type"]) =>
  workers.some((worker) => worker.bindings.some((binding) => binding.type === type));

/** The disk service a Worker's Durable Objects are kept on. */
const storageOf = (worker: WorkerSpec, options: PoolConfigOptions) =>
  options.clustered ? CLUSTER_STORAGE : `${worker.name}-do-storage`;

/** The Worker's own service: its modules, bindings and Durable Object classes. */
const workerService = (worker: WorkerSpec, options: PoolConfigOptions): Service => {
  const storage = storageOf(worker, options);
  const stateful = worker.durableObjects.length > 0 || worker.workflows.length > 0;
  return {
    name: worker.name,
    worker: {
      modules: worker.modules.map(moduleOf),
      compatibilityDate: worker.compatibilityDate,
      compatibilityFlags: [...worker.compatibilityFlags],
      bindings: worker.bindings.map((binding) => bindingOf(worker, binding)),
      durableObjectNamespaces:
        worker.durableObjects.length === 0
          ? undefined
          : worker.durableObjects.map((object) => ({
              className: object.className,
              // The key every object id of the class derives from: a Worker
              // renamed, or a class moved to another Worker, starts empty.
              uniqueKey: `${worker.name}-${object.className}`,
              enableSql: object.sqlite,
            })),
      durableObjectStorage: stateful ? { localDisk: storage } : undefined,
      cacheApiOutbound: `${worker.name}-cache`,
      globalOutbound: worker.outbound,
      tails: worker.tails?.length ? [...worker.tails] : undefined,
      streamingTails: worker.streamingTails?.length ? [...worker.streamingTails] : undefined,
      workflowsEngine:
        worker.workflows.length === 0
          ? undefined
          : {
              actorClass: { name: `${worker.name}-workflows`, entrypoint: "Engine" },
              workflows: worker.workflows.map((workflow) => ({
                className: workflow.className,
                name: workflow.name,
                bindingService: {
                  name: `${worker.name}-workflows`,
                  entrypoint: "WorkflowBinding",
                  props: { json: json({ workflow: workflow.name }) },
                },
              })),
            },
    },
  };
};

/** The services of one Worker, and the directories its disks need. */
const servicesOf = (
  worker: WorkerSpec,
  options: PoolConfigOptions,
): { readonly services: Service[]; readonly dirs: string[] } => {
  const root = `${options.dataDir}/workers/${worker.name}`;
  const services: Service[] = [];
  const dirs: string[] = [];
  const state = (name: string, path: string) => {
    dirs.push(path);
    services.push(disk(name, path));
  };
  const storage = storageOf(worker, options);
  const stateful = worker.durableObjects.length > 0 || worker.workflows.length > 0;

  const flag = (name: string) => worker.compatibilityFlags.includes(name);
  const preserve =
    flag(PRESERVE_NON_RETRYABLE) ||
    (worker.compatibilityDate >= "2026-05-14" &&
      !flag("workflows_replace_non_retryable_error_message"));

  if (worker.modules.length > 0 || worker.deployment === true) {
    // A deployment's own service is in the bucket, not in this configuration.
    if (worker.deployment !== true) services.push(workerService(worker, options));

    if (!options.clustered && stateful) state(storage, `${root}/do`);

    // A database a Hyperdrive binding reaches: a TCP address outside the pool.
    for (const binding of worker.bindings) {
      if (binding.type === "hyperdrive") {
        services.push({
          name: `${worker.name}-hyperdrive-${binding.name.toLowerCase()}`,
          external: { address: `${binding.host}:${binding.port}`, tcp: {} },
        });
      }
    }

    dirs.push(`${root}/cache`);
    services.push({ name: `${worker.name}-cache`, cache: { path: `${root}/cache` } });
  }

  if (worker.workflows.length > 0) {
    const name = `${worker.name}-workflows`;
    state(`${name}-storage`, `${root}/workflows`);
    services.push(
      bundled({
        name,
        module: "workflows.js",
        flags: preserve ? [PRESERVE_NON_RETRYABLE] : [],
        storage: `${name}-storage`,
        bindings: [
          ...worker.workflows.map((workflow) => ({
            name: `workflow:${workflow.name}`,
            durableObjectNamespace: {
              className: workflowNamespaceKey(workflow.name),
              serviceName: worker.name,
            },
          })),
          {
            name: "WORKFLOWS",
            json: json(
              Object.fromEntries(
                worker.workflows.map((workflow) => [
                  workflow.name,
                  {
                    ...(workflow.steps === undefined ? {} : { steps: workflow.steps }),
                    ...(workflow.retention === undefined ? {} : { retention: workflow.retention }),
                  },
                ]),
              ),
            ),
          },
        ],
      }),
    );
  }

  if (worker.assets !== undefined) {
    services.push({
      name: `${worker.name}-assets`,
      assets: {
        path: worker.assets.directory,
        config: json(worker.assets.config),
        userWorker: worker.modules.length === 0 ? undefined : worker.name,
        ...(worker.modules.length === 0
          ? {
              compatibilityDate: worker.compatibilityDate,
              compatibilityFlags: [...worker.compatibilityFlags],
            }
          : {}),
      },
    });
  }

  return { services, dirs };
};

/** The services the pool's Workers share, and the directories their disks need. */
const sharedServices = (
  workers: ReadonlyArray<WorkerSpec>,
  options: PoolConfigOptions,
): { readonly services: Service[]; readonly dirs: string[] } => {
  const services: Service[] = [];
  const dirs: string[] = [];
  const state = (name: string, path: string) => {
    dirs.push(path);
    services.push(disk(name, path));
  };
  const clustered: Capnp.Value[] = options.clustered ? [{ name: "CLUSTERED", json: "true" }] : [];

  if (options.clustered) {
    // One disk for every class of every Worker: workerd names it, and a
    // cluster's deployments expect it.
    state(CLUSTER_STORAGE, `${options.dataDir}/do`);
  }

  if (has(workers, "kv_namespace")) {
    state(`${KV}-storage`, `${options.dataDir}/kv`);
    if (options.clustered) {
      // Values too large for a row live in the cluster's bucket, where
      // every node reads them, with a cache of them on the node's own disk.
      services.push({ name: `${KV}-blobs`, bucket: { path: "kv" } });
      state(`${KV}-blob-cache`, `${options.dataDir}/kv-cache`);
    } else {
      state(`${KV}-blobs`, `${options.dataDir}/kv/blobs`);
    }
    services.push(
      bundled({
        name: KV,
        module: "kv.js",
        class: ["SHARD", "KVNamespace"],
        storage: `${KV}-storage`,
        bindings: [
          { name: "BLOBS", service: `${KV}-blobs` },
          ...(options.clustered
            ? [{ name: "BLOB_CACHE", service: `${KV}-blob-cache` }, ...clustered]
            : []),
        ],
      }),
    );
  }

  if (has(workers, "r2_bucket")) {
    state(`${R2}-storage`, `${options.dataDir}/r2`);
    services.push({ name: `${R2}-blobs`, bucket: { path: "r2", localDisk: `${R2}-storage` } });
    services.push(
      bundled({
        name: R2,
        module: "r2.js",
        storage: `${R2}-storage`,
        bindings: [{ name: "BLOBS", service: `${R2}-blobs` }],
      }),
    );
  }

  if (has(workers, "d1")) {
    state(`${D1}-storage`, `${options.dataDir}/d1`);
    services.push(
      bundled({
        name: D1,
        module: "d1.js",
        class: ["DATABASE", "D1Database"],
        storage: `${D1}-storage`,
      }),
    );
  }

  const consumers = workers.flatMap((worker) =>
    worker.queueConsumers.map((consumer) => ({ worker: worker.name, ...consumer })),
  );
  if (has(workers, "queue") || consumers.length > 0) {
    state(`${QUEUES}-storage`, `${options.dataDir}/queues`);
    services.push(
      bundled({
        name: QUEUES,
        module: "queues.js",
        flags: ["service_binding_extra_handlers"],
        class: ["SHARD", "QueueShard"],
        storage: `${QUEUES}-storage`,
        bindings: [
          {
            name: "CONSUMERS",
            json: json(
              Object.fromEntries(
                consumers.map(({ worker, queue, ...settings }) => [
                  queue,
                  // The consumer is the binding named after its Worker, below.
                  { consumer: worker, ...settings },
                ]),
              ),
            ),
          },
          ...[...new Set(consumers.map((consumer) => consumer.worker))].map((worker) => ({
            name: worker,
            service: worker,
          })),
          ...clustered,
        ],
      }),
    );
  }

  const scheduled = workers.filter((worker) => worker.crons.length > 0);
  if (scheduled.length > 0) {
    state(`${CRON}-storage`, `${options.dataDir}/cron`);
    services.push(
      bundled({
        name: CRON,
        module: "cron.js",
        flags: ["service_binding_extra_handlers"],
        class: ["SCHEDULE", "Schedule"],
        storage: `${CRON}-storage`,
        bindings: [
          {
            name: "CRONS",
            json: json(Object.fromEntries(scheduled.map((worker) => [worker.name, worker.crons]))),
          },
          ...scheduled.map((worker) => ({ name: worker.name, service: worker.name })),
        ],
      }),
    );
  }

  if (has(workers, "ratelimit")) {
    services.push(bundled({ name: RATELIMIT, module: "ratelimit.js" }));
  }

  return { services, dirs };
};

/** A queue was given more than one consumer. */
export const duplicateConsumers = (workers: ReadonlyArray<WorkerSpec>) => {
  const seen = new Map<string, string>();
  const duplicates: Array<{ queue: string; workers: [string, string] }> = [];
  for (const worker of workers) {
    for (const consumer of worker.queueConsumers) {
      const first = seen.get(consumer.queue);
      if (first !== undefined)
        duplicates.push({ queue: consumer.queue, workers: [first, worker.name] });
      else seen.set(consumer.queue, worker.name);
    }
  }
  return duplicates;
};

/** The configuration of a pool that hosts `workers`, and the directories it needs. */
export const poolConfig = (
  workers: ReadonlyArray<WorkerSpec>,
  options: PoolConfigOptions,
): { readonly config: string; readonly dirs: ReadonlyArray<string> } => {
  const built = [
    ...workers.map((worker) => servicesOf(worker, options)),
    sharedServices(workers, options),
  ];
  return {
    config: Capnp.configFile({
      services: built.flatMap((each) => each.services),
      sockets: workers.map((worker) => ({
        name: worker.name,
        address: `*:${worker.port}`,
        ...(options.tls === undefined || options.tls.plain.includes(worker.name)
          ? { http: {} }
          : {
              https: {
                tlsOptions: {
                  keypair: {
                    privateKey: Capnp.fromNodeEnvironment(options.tls.privateKeyVariable, "base64"),
                    certificateChain: options.tls.certificate,
                  },
                },
              },
            }),
        // Requests go to the assets service first when there is one: it
        // serves the files and hands everything else to the Worker.
        service: worker.assets === undefined ? worker.name : `${worker.name}-assets`,
      })),
    }),
    dirs: [...new Set(built.flatMap((each) => each.dirs))].sort(),
  };
};

/**
 * A Worker's own service as a named deployment: a configuration that holds
 * that one service, which `workerd deploy` publishes to the cluster's
 * bucket. It refers to the pool's other services by name.
 */
export const deploymentConfig = (worker: WorkerSpec, options: PoolConfigOptions): string =>
  `using Workerd = import "/workerd/workerd.capnp";\n\nconst deployment :Workerd.Config = ${Capnp.encode(
    { services: [workerService(worker, options)] },
  )};\n`;
