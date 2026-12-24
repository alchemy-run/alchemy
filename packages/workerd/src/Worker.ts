import {
  isSqlMigrationsExport,
  type SqlMigrationSnapshot,
  type SqlMigrationsExport,
} from "@alchemy.run/sql/Migrations/Embedded";
import type { Dependencies } from "alchemy/Dependencies";
import type { InputProps } from "alchemy/Input";
import type { Named, Tag } from "alchemy/Named";
import {
  Platform,
  type Main,
  type MainRpc,
  type MakeShape,
  type PlatformIdentity,
  type PlatformProps,
  type PlatformServices,
} from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import { isResourceOfType, type Resource } from "alchemy/Resource";
import type { Rpc } from "alchemy/Rpc";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self, type Self as SelfService } from "alchemy/Self";
import { Stack } from "alchemy/Stack";
import { isDurableObjectExport } from "alchemy/Workers/DurableObject";
import type {
  WorkerBuildOptions,
  WorkerRuntimeServicesOptions,
} from "alchemy/Workers/Workerd/Bundle";
import { Request } from "alchemy/Workers/Workerd/Request";
import type { InboundSocket } from "alchemy/Workers/Workerd/Socket";
import type { ConfigError } from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import { PoolHost, type HostedWorker } from "./Host.ts";
import type { Providers } from "./Providers.ts";
import type {
  QueueConsumer,
  WorkerBinding,
  WorkerBindingContract,
  WorkflowSettings,
} from "./WorkerBinding.ts";
import {
  bindWorkerBindings,
  splitWorkerEnv,
  type WorkerBindingDeclaration,
  type WorkerBindingProps,
} from "./WorkerBindings.ts";
import { WorkerEnvironment, WorkerTypeId } from "./WorkerRuntime.ts";
import { makeWorkerRuntimeContext, type WorkerRuntimeContext } from "./WorkerRuntimeContext.ts";

export * from "./WorkerRuntime.ts";
export { Request } from "alchemy/Workers/Workerd/Request";
export type { WorkerBuildOptions, WorkerRuntimeServicesOptions };

export const isWorker = <T>(value: T): value is T & Worker => isResourceOfType(value, WorkerTypeId);

/**
 * The compatibility date a Worker gets when it sets none. workerd refuses a
 * date later than its own build, so this follows the workerd version pools
 * run by default.
 */
export const DEFAULT_COMPATIBILITY_DATE = "2026-12-16";

export type WorkerEnv = Record<
  string,
  | string
  | number
  | boolean
  | null
  | readonly unknown[]
  | { readonly [key: string]: unknown }
  | Redacted.Redacted<string>
  | WorkerBindingDeclaration
>;

/** A Worker's static assets: a directory, and how workerd serves it. */
export interface AssetsProps {
  /** The directory of files to serve, relative to where the deploy runs. */
  directory: string;
  /** How a path with no file extension finds an HTML file. */
  htmlHandling?: "auto-trailing-slash" | "force-trailing-slash" | "drop-trailing-slash" | "none";
  /** What a path with no file answers with. */
  notFoundHandling?: "single-page-application" | "404-page" | "none";
  /** The paths, or all of them, that go to the Worker before a file is looked up. */
  runWorkerFirst?: boolean | string[];
}

export interface WorkerProps extends PlatformProps {
  /**
   * The module whose default export is the Worker. An Effect Worker passes
   * `import.meta.url`; a plain Worker passes the path of a module that
   * exports its handlers.
   */
  main?: string;
  /**
   * The Worker's name on its pool: a DNS label of 1 to 63 lowercase
   * letters, digits and hyphens. Other Workers of the pool bind it by this
   * name, and its Durable Objects are stored under it, so a Worker given
   * another name starts with empty objects.
   * @default ${stack}-${stage}-${id}
   */
  name?: string;
  /**
   * The port the Worker's HTTP socket listens on, on every node of its
   * pool. The pool's load balancer or published port forwards to it.
   * @default a port chosen from the Worker's name, between 20000 and 39999
   */
  port?: number;
  /** The compatibility date and flags the Worker runs with. */
  compatibility?: {
    /**
     * A date later than the pool's workerd build stops the nodes from starting.
     * @default "2026-12-16"
     */
    date?: string;
    /** @default ["nodejs_compat"] */
    flags?: string[];
  };
  /**
   * Publish the Worker to the cluster's bucket as a named deployment
   * instead of building it into the node image. A change to its code then
   * restarts the nodes without building a new image.
   *
   * The pool's bucket has to be one the deploy can reach with keys
   * (`WorkerdCloudflare.R2Bucket`, `Workerd.ExternalBucket`), and the
   * `workerd` package has to be installed where the deploy runs. A
   * deployment can't read the node's environment, so the Worker can't have
   * secrets, and it can't have static assets, Workflows or Hyperdrive.
   * @default false
   */
  deployment?: boolean;
  /**
   * What the Worker finds in `env`. A string is a text binding, a `Redacted`
   * is a secret the nodes read from their environment, and any other value
   * is a JSON binding.
   *
   * On a plain Worker an entry can also be a declaration: a KV Namespace, R2
   * Bucket, D1 Database, Queue, Worker or Durable Object class, which its
   * module reads as workerd's own client. A Durable Object class named
   * without another Worker's name is one the module exports. An Effect
   * Worker binds these in its Construction phase instead.
   */
  env?: WorkerEnv;
  /**
   * Cron expressions, in UTC, that run the Worker's `scheduled` handler.
   * `Workerd.cron` declares one beside the code that handles it.
   */
  crons?: string[];
  /**
   * Workers of the same pool that receive this Worker's logs, exceptions
   * and request outcomes in their `tail` handler, once each invocation
   * ends: a `Workerd.Worker`, or a Worker's name.
   */
  tailConsumers?: (string | Worker)[];
  /**
   * Workers of the same pool that receive this Worker's events in their
   * `tailStream` handler while the invocation is still running.
   */
  streamingTailConsumers?: (string | Worker)[];
  /**
   * A Worker of the same pool that every outbound `fetch` of this Worker
   * goes to, in place of the internet: it can log, refuse or forward each
   * request. A `Workerd.Worker`, or a Worker's name.
   * @default the internet
   */
  outbound?: string | Worker;
  /** @internal The declarations of a plain Worker's `env`. */
  bindings?: WorkerBindingProps;
  /** @internal The Durable Object classes a plain Worker's module exports. */
  durableObjects?: string[];
  /** Static assets served beside, or instead of, the Worker's code. */
  assets?: string | AssetsProps;
  /** Bundler options, merged over Alchemy's defaults. */
  build?: WorkerBuildOptions;
  /** @internal The classes the Worker's Construction phase exported. */
  exports?: Record<string, unknown>;
}

/** A Worker as its pool's configuration needs it described. */
export interface WorkerDescription {
  /** The Worker's logical id. */
  id: string;
  /** The Worker's name on the pool. */
  name: string;
  port: number;
  /** What the pool's host routes the Worker's socket by. */
  route: Record<string, string>;
  /** The module the pool bundles, or `undefined` for a Worker that only serves assets. */
  main: string | undefined;
  /** The Worker has no Effect implementation: `main` is bundled as it is. */
  external: boolean;
  /** Published to the bucket as a named deployment, not built into the node image. */
  deployment: boolean;
  compatibility: { date: string; flags: string[] };
  bindings: WorkerBinding[];
  /** The values of the Worker's secret bindings, by binding name. */
  secrets: Record<string, Redacted.Redacted<string>>;
  durableObjects: Array<{ className: string; sqlite: boolean }>;
  /** The SQL migrations its Durable Object classes captured, by capture key. */
  sqlMigrations: Record<string, SqlMigrationSnapshot>;
  crons: string[];
  /** The names of the Workers that receive this one's events once an invocation ends. */
  tails: string[];
  /** The names of the Workers that receive this one's events as they happen. */
  streamingTails: string[];
  /** The name of the Worker this one's outbound requests go to, if not the internet. */
  outbound: string | undefined;
  queueConsumers: QueueConsumer[];
  workflows: WorkflowSettings[];
  assets: AssetsProps | undefined;
  build: WorkerBuildOptions | undefined;
}

export interface WorkerAttributes {
  /** The Worker's name on its pool. */
  workerName: string;
  /** Where callers reach the Worker: the pool's published port or load balancer. */
  url: string;
  /** The port the Worker listens on, on every node of its pool. */
  port: number;
  /** The name of the pool that hosts the Worker. */
  pool: string;
  /** What the pool builds its nodes' configuration from. */
  description: WorkerDescription;
}

export interface Worker extends Resource<
  WorkerTypeId,
  WorkerProps,
  WorkerAttributes,
  WorkerBindingContract & {
    /** Where the pool the Worker was given puts it. */
    placement?: HostedWorker;
  },
  Providers
> {}

export type WorkerServices = Worker | Request | WorkerEnvironment | SelfService;

/**
 * The handler for inbound TCP connections: another Worker's `connect()`
 * over a service binding. Runs once per connection; the connection stays
 * open until the Effect settles.
 */
export type ConnectHandler<Req = never> = (
  socket: InboundSocket,
) => Effect.Effect<void, never, PlatformServices | RuntimeContext | Scope.Scope | Req>;

export type WorkerShape<Req = never> = Main<WorkerServices | Req> & {
  /** Accept inbound TCP connections. See {@link ConnectHandler}. */
  connect?: ConnectHandler<WorkerServices | Req>;
} & MainRpc<WorkerServices | Req>;

/** A Worker was deployed without a pool to run on. */
export class WorkerHasNoPool extends Data.TaggedError("Workerd.WorkerHasNoPool")<{
  readonly message: string;
}> {}

/** A Worker prop that workerd does not accept. */
export class InvalidWorker extends Data.TaggedError("Workerd.InvalidWorker")<{
  readonly message: string;
}> {}

/** The names of the Workers a prop lists: each a name, or a Worker's resolved attributes. */
const workerNames = (workers: ReadonlyArray<string | Worker> | undefined): string[] =>
  (workers ?? []).flatMap((worker) => {
    const name =
      typeof worker === "string" ? worker : (worker as { workerName?: unknown }).workerName;
    return typeof name === "string" ? [name] : [];
  });

const WORKER_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Hosts a Worker on a pool: what a pool Layer registers with the Worker it is provided to. */
export type HostOnPool = (worker: Worker) => Effect.Effect<void>;

export interface WorkerdRuntimeContext extends WorkerRuntimeContext {
  /**
   * Called by the pool Layer provided to this Worker's own Effect: `host`
   * runs once the Construction phase has.
   * @internal
   */
  readonly registerPool: (host: HostOnPool) => Effect.Effect<void>;
}

/**
 * Host a plain Worker on the pool its declaration was given. It has no
 * Construction phase for a pool Layer to register with, so the declaration
 * reads the pool from its own context.
 */
const hostDeclared = (worker: Worker) =>
  PoolHost.pipe(
    Effect.serviceOption,
    Effect.flatMap(
      Option.match({
        // Its provider reports the missing pool, naming the Worker.
        onNone: () => Effect.void,
        onSome: (pool) => pool.host(worker),
      }),
    ),
  );

const createRuntimeContext = (id: string): WorkerdRuntimeContext => {
  const base = makeWorkerRuntimeContext(id);
  let own: HostOnPool | undefined;
  const serve = base.serve!.bind(base);
  return Object.assign(base, {
    // A Worker that only hosts Durable Objects has no handlers, and still
    // has to be hosted: `serve` is where that happens.
    alwaysServe: true as const,
    registerPool: (host: HostOnPool) =>
      Effect.sync(() => {
        own = host;
      }),
    serve: ((handler, options) =>
      Effect.andThen(
        serve(handler, options),
        globalThis.__ALCHEMY_RUNTIME__
          ? Effect.void
          : // The Construction phase has run: every binding is on the Worker.
            // A Worker given no pool is reported by its provider, by name.
            own === undefined
            ? Effect.void
            : Effect.flatMap(Self(WorkerTypeId), (self) => own!(self as unknown as Worker)),
      )) as WorkerRuntimeContext["serve"],
  });
};

/**
 * A Worker on a workerd pool: a program the pool's nodes run in an isolate,
 * with an HTTP socket of its own, bindings to the pool's services, and the
 * Durable Object classes it hosts.
 *
 * It has the two phases of `Cloudflare.Worker`. The outer Effect runs when
 * the Stack deploys and when an isolate starts: it binds resources and
 * resolves dependencies. It returns the Worker's handlers (`fetch`, and any
 * RPC methods), which run once per event.
 *
 * Where it runs is a pool Layer (`WorkerdDocker.SwarmPool("Default")`),
 * provided to the Worker's Effect. Every Worker given the same pool runs on
 * the same nodes.
 *
 * ### Declaring a Worker
 * **Example:** A pool, and the bucket its instances share
 * ```typescript
 * export const Bucket = WorkerdDocker.VersityBucket("State");
 *
 * export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** A Worker on the pool
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         return HttpServerResponse.text("Hello, world!");
 *       }),
 *     };
 *   }).pipe(Effect.provide(Default)),
 * ) {}
 * ```
 *
 * ### Binding a resource
 * **Example:** Reading and writing a bucket
 * ```typescript
 * export const Uploads = Workerd.R2.Bucket("Uploads");
 *
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const bucket = yield* Workerd.R2.ReadWriteBucket(Uploads);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* bucket.put("hello.txt", "Hello, world!");
 *         return HttpServerResponse.text("stored");
 *       }),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding))),
 * ) {}
 * ```
 *
 * ### Configuring a Worker
 * **Example:** A name, a port and values in `env`
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   {
 *     main: import.meta.url,
 *     name: "api",
 *     port: 8080,
 *     env: { GREETING: "hello", API_KEY: Config.Redacted("API_KEY") },
 *   },
 *   Effect.gen(function* () {
 *     return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
 *   }).pipe(Effect.provide(Default)),
 * ) {}
 * ```
 *
 * ### Deploying a Worker written without Effect
 * **Example:** A module that exports its own handlers and reads `env`
 * ```typescript
 * export const Legacy = Workerd.Worker("Legacy", {
 *   main: "./src/worker.ts",
 *   env: {
 *     SESSIONS: Sessions,
 *     TALLY: Workerd.DurableObject<Tally>("Tally"),
 *     GREETING: "hello",
 *   },
 * }).pipe(Effect.provide(Default));
 *
 * // src/worker.ts: `async fetch(request, env: LegacyEnv)`
 * export type LegacyEnv = Workerd.InferEnv<typeof Legacy>;
 * ```
 *
 * @resource
 */
export const Worker: {
  /** A plain Worker: its `env` types what its module is handed. */
  <const Env extends WorkerEnv>(
    id: string,
    props: InputProps<Omit<WorkerProps, "env">> & { env: Env },
  ): Effect.Effect<Worker & { readonly "~alchemy/WorkerEnv": Env }, never, Providers | PoolHost>;
  /**
   * A Worker with no Effect of its own: a plain module, or only assets. Its
   * declaration requires the pool, since it has no Effect to give one to.
   */
  (id: string, props: InputProps<WorkerProps>): Effect.Effect<Worker, never, Providers | PoolHost>;
} & Platform<Worker, WorkerServices, WorkerShape, WorkerdRuntimeContext> &
  Effect.Effect<Worker & WorkerdRuntimeContext & RuntimeContext, never, Worker> & {
    <Self, Shape extends WorkerShape, Deps = never>(): {
      <const Id extends string>(
        id: Id,
      ): Effect.Effect<Worker & Rpc<Self> & Dependencies<Deps>, never, Self | Providers> &
        Named<Id> &
        PlatformIdentity<Id> & {
          new (_: never): MakeShape<Shape, WorkerShape> & Named<Id> & Tag<WorkerTypeId>;
          of(shape: Shape & WorkerShape): MakeShape<Shape, WorkerShape>;
          make<PropsReq = never, InitReq = never>(
            props:
              | InputProps<WorkerProps>
              | Effect.Effect<InputProps<WorkerProps>, ConfigError, PropsReq>,
            impl: Effect.Effect<Shape, ConfigError, InitReq>,
          ): Layer.Layer<
            Self,
            never,
            Providers | Exclude<PropsReq | InitReq, Self | WorkerServices | Tag<WorkerTypeId>>
          >;
        };
    };
  } = Platform(WorkerTypeId, {
  // A Worker with no Effect implementation never runs `serve`, so the pool
  // its declaration was given hosts it here.
  // The hook is handed the props as they were written: the resource
  // carries whether it was declared without an implementation.
  onCreate: (resource: Worker) => {
    const props = resource.Props as WorkerProps | undefined;
    return globalThis.__ALCHEMY_RUNTIME__ || props?.isExternal !== true
      ? Effect.void
      : Effect.andThen(bindWorkerBindings(resource, props.bindings), hostDeclared(resource));
  },
  // A plain Worker's `env` holds declarations beside its values: they are
  // bound, not passed, and name the classes its module exports.
  transformProps: (_id: string, props: WorkerProps | undefined) => {
    if (globalThis.__ALCHEMY_RUNTIME__ || props?.env === undefined) return Effect.succeed(props);
    const { values, declarations, classes } = splitWorkerEnv(props.env);
    return Effect.succeed(
      Object.keys(declarations).length === 0
        ? props
        : { ...props, env: values, bindings: declarations, durableObjects: classes },
    );
  },
  createRuntimeContext,
});

const descriptionOf = Effect.fn(function* (input: {
  readonly id: string;
  readonly news: WorkerProps;
  readonly bindings: ReadonlyArray<{ readonly data: Worker["Binding"] }>;
}) {
  const { id, news } = input;
  const stack = yield* Stack;

  let placement: HostedWorker | undefined;
  const bound: WorkerBinding[] = [];
  const env: Record<string, unknown> = { ...news.env };
  const crons = new Set(news.crons ?? []);
  const queueConsumers: QueueConsumer[] = [];
  const workflows = new Map<string, WorkflowSettings>();
  for (const { data } of input.bindings) {
    placement = data.placement ?? placement;
    bound.push(...(data.bindings ?? []));
    Object.assign(env, data.env);
    for (const cron of data.crons ?? []) crons.add(cron);
    queueConsumers.push(...(data.queueConsumers ?? []));
    for (const workflow of data.workflows ?? []) workflows.set(workflow.name, workflow);
  }
  if (placement === undefined) {
    return yield* new WorkerHasNoPool({
      message:
        `Workerd.Worker '${id}' has no pool. Provide a pool Layer to the Worker's Effect, or to ` +
        `the declaration of a Worker written without Effect: .pipe(Effect.provide(Default)).`,
    });
  }
  if (!WORKER_NAME.test(placement.name)) {
    return yield* new InvalidWorker({
      message:
        `Workerd.Worker '${id}' is named '${placement.name}'. A Worker's name is a DNS label: ` +
        `1 to 63 lowercase letters, digits and hyphens, starting and ending with a letter or digit.`,
    });
  }

  // The last binding of a name wins, as the last value of an env key does.
  const bindings = new Map<string, WorkerBinding>();
  const secrets: Record<string, Redacted.Redacted<string>> = {};
  const add = (binding: WorkerBinding) => bindings.set(binding.name, binding);
  add({ type: "plain_text", name: "ALCHEMY_PHASE", text: "runtime" });
  add({ type: "plain_text", name: "ALCHEMY_WORKER_NAME", text: placement.name });
  add({ type: "plain_text", name: "ALCHEMY_STACK_NAME", text: stack.name });
  add({ type: "plain_text", name: "ALCHEMY_STAGE", text: stack.stage });
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (Redacted.isRedacted(value)) {
      secrets[name] = Redacted.make(String(Redacted.value(value)));
      add({ type: "secret_text", name });
    } else if (typeof value === "string") {
      add({ type: "plain_text", name, text: value });
    } else {
      add({ type: "json", name, json: value });
    }
  }
  for (const binding of bound) add(binding);

  const assets: AssetsProps | undefined =
    news.assets === undefined
      ? undefined
      : typeof news.assets === "string"
        ? { directory: news.assets }
        : news.assets;

  if (news.deployment === true) {
    // A deployment can't read the node's environment or define a disk.
    const refused =
      Object.keys(secrets).length > 0
        ? "secrets"
        : assets !== undefined
          ? "static assets"
          : workflows.size > 0
            ? "Workflows"
            : [...bindings.values()].some((binding) => binding.type === "hyperdrive")
              ? "a Hyperdrive binding"
              : undefined;
    if (refused !== undefined) {
      return yield* new InvalidWorker({
        message:
          `Workerd.Worker '${id}' is published as a named deployment and has ${refused}. ` +
          `workerd serves a deployment without them: remove \`deployment\`, or what it can't have.`,
      });
    }
  }

  const description: WorkerDescription = {
    id,
    name: placement.name,
    port: placement.port,
    route: placement.route ?? {},
    main: news.main,
    external: news.isExternal === true,
    deployment: news.deployment === true,
    compatibility: {
      date: news.compatibility?.date ?? DEFAULT_COMPATIBILITY_DATE,
      flags: [...new Set(["nodejs_compat", ...(news.compatibility?.flags ?? [])])].sort(),
    },
    bindings: [...bindings.values()].sort((a, b) => a.name.localeCompare(b.name)),
    secrets,
    durableObjects: [
      ...Object.entries(news.exports ?? {})
        .filter(([, value]) => isDurableObjectExport(value))
        .map(([className]) => className),
      ...(news.durableObjects ?? []),
    ]
      .map((className) => ({ className, sqlite: true }))
      .sort((a, b) => a.className.localeCompare(b.className)),
    sqlMigrations: Object.fromEntries(
      Object.entries(news.exports ?? {})
        .filter((entry): entry is [string, SqlMigrationsExport] => isSqlMigrationsExport(entry[1]))
        .map(([key, value]) => [key, value.snapshot] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    crons: [...crons].sort(),
    tails: workerNames(news.tailConsumers),
    streamingTails: workerNames(news.streamingTailConsumers),
    outbound: workerNames(news.outbound === undefined ? [] : [news.outbound])[0],
    queueConsumers: queueConsumers.sort((a, b) => a.queue.localeCompare(b.queue)),
    workflows: [...workflows.values()].sort((a, b) => a.name.localeCompare(b.name)),
    assets,
    build: news.build,
  };
  return { placement, description };
});

export const WorkerProvider = () =>
  Provider.succeed(Worker, {
    stables: ["workerName"],
    reconcile: ({ id, news, bindings }) =>
      descriptionOf({ id, news, bindings }).pipe(
        Effect.map(({ placement, description }): WorkerAttributes => ({
          workerName: placement.name,
          url: placement.url,
          port: placement.port,
          pool: placement.pool,
          description,
        })),
      ),
    delete: () => Effect.void,
  });
