/**
 * What every pool Layer shares, whatever runs its nodes: place each Worker
 * given the pool, collect them on the pool resource, bundle each one, and
 * write the directory a node image is built from (the bundles, the
 * configuration that serves them, and the launcher). A host only declares
 * where callers reach a Worker and the service that runs the nodes.
 *
 * @internal
 */
import { createHash } from "node:crypto";
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import type * as Bundle from "alchemy/Bundle/Bundle";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { Self } from "alchemy/Self";
import { Stack } from "alchemy/Stack";
import * as Shared from "alchemy/Workers/Workerd/Bundle";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { DatabaseMigrations, type DatabaseMigrationsTarget } from "../D1/Migrations.ts";
import { ClusterBucket, PoolHost, type ClusterBucketShape } from "../Host.ts";
import { Pool } from "../Pool.ts";
import type { Providers } from "../Providers.ts";
import type { Worker, WorkerDescription, WorkerdRuntimeContext } from "../Worker.ts";
import { DEFAULT_COMPATIBILITY_DATE } from "../Worker.ts";
import type { WorkerBinding } from "../WorkerBinding.ts";
import { WorkerTypeId } from "../WorkerRuntime.ts";
import {
  ADMIN_DATABASES_BINDING,
  ADMIN_MODULE,
  ADMIN_TOKEN_BINDING,
  ADMIN_WORKER,
} from "./Admin.ts";
import { WorkerDeployment } from "./Deployment.ts";
import { LAUNCHER } from "./Launcher.ts";
import { CLUSTER_PORT, portOf, stackDnsLabel } from "./Naming.ts";
import {
  duplicateConsumers,
  deploymentConfig,
  poolConfig,
  secretVariable,
  type WorkerModule,
  type WorkerSpec,
} from "./PoolConfig.ts";

/** The workerd release a pool's nodes run when the pool names none. */
export const DEFAULT_WORKERD_VERSION = "1.20261202.1";

/** Where a node keeps the state of its disk services. */
export const DATA_DIR = "/data";

export interface PoolSettings {
  /**
   * The name the pool is known by, in the names of the services that run it.
   * @default ${stack}-${stage}-${id}
   */
  name?: string;
  /**
   * The workerd release the nodes run: a tag of the `cloudflare/workerd`
   * image. Every Worker's compatibility date must be one this release
   * supports.
   * @default "1.20261202.1"
   */
  version?: string;
  /**
   * How long a node that is asked to stop takes to hand its Durable
   * Objects to the others and exit. The host gives the node this long, and
   * a margin, before it kills it.
   * @default "8 seconds"
   */
  stopTimeout?: number;
  /**
   * Serve every Worker over TLS, terminated by workerd itself, with this
   * certificate. Without it a Worker serves plain HTTP, for the platform's
   * load balancer to terminate TLS in front of.
   *
   * The private key is a secret of the pool: its nodes read it from their
   * environment as they start, and it is never written to the node image.
   */
  tls?: {
    /** The certificate chain, in PEM, the leaf first. */
    certificate: string;
    /** The certificate's private key, in PEM. */
    privateKey: Redacted.Redacted<string>;
  };
}

/** A Worker's socket, as a host publishes or routes to it. */
export interface PoolSocket {
  /** The Worker's name. */
  readonly name: string;
  /** The port its socket listens on, on every node. */
  readonly port: number;
  /** What the host said it routes the socket by, in `url`. */
  readonly route: Record<string, string>;
}

/** Where callers reach a Worker, and what the host's nodes route it by. */
export interface PoolRoute {
  readonly url: Input<string>;
  readonly route?: Record<string, Input<string>> | undefined;
}

/** What a host needs to declare the service that runs the pool's nodes. */
export interface PoolNodes<Ingress> {
  /** What the host declared for callers to reach the pool's Workers. */
  readonly ingress: Ingress;
  /** The bucket the nodes share: the one the pool was given, or the host's own. */
  readonly bucket: ClusterBucketShape;
  /**
   * The sockets this declaration is for, with what `url` returned for each:
   * the Worker being placed, and the pool's admin Worker. `sockets` lists
   * every Worker's once the pool knows them all; these are known as the
   * Stack is declared, so a host can declare a resource for each.
   */
  readonly declared: ReadonlyArray<{
    readonly name: string;
    readonly port: number;
    readonly route: PoolRoute;
  }>;
  readonly pool: Pool;
  /** The pool's name, a DNS label. */
  readonly name: string;
  /**
   * The node image's build context: a directory holding each Worker's
   * bundle, the `config.capnp` that serves them, the launcher and a
   * `Dockerfile`, and a hash of its contents, which changes whenever any
   * of them does.
   */
  readonly program: Output.Output<{ readonly dir: string; readonly hash: string }>;
  /** Environment every node needs, as plain strings. */
  readonly environment: Output.Output<Record<string, string>>;
  /** The nodes' secrets, for a host to deploy through its platform's secret store. */
  readonly secrets: Output.Output<Record<string, Redacted.Redacted<string>>>;
  /** The Workers' sockets, sorted by name. */
  readonly sockets: Output.Output<ReadonlyArray<PoolSocket>>;
  /** The port the nodes reach each other on, which only they should. */
  readonly clusterPort: number;
  /** How long the host gives a node to stop, in seconds. */
  readonly stopGracePeriod: number;
}

const output = <T>(value: Input<T>): Output.Output<T> =>
  (Output.isOutput(value) ? value : Output.literal(value)) as Output.Output<T>;

/**
 * A pool Layer: `bucket` is the bucket the nodes share when the pool was
 * given none; `ingress` declares where callers reach the pool's Workers,
 * before its nodes; `url` is where they reach one of them; `nodes` declares
 * the service that runs the nodes.
 */
export const makePoolLayer = <Req, Ingress = void>(options: {
  readonly label: string;
  readonly id: string;
  readonly settings: PoolSettings;
  /** The longest pool name the host accepts. @default 63 */
  readonly nameLength?: number;
  /** What callers reach the pool through, declared before its nodes. */
  readonly ingress: (name: string) => Effect.Effect<Ingress, never, Req>;
  /** Where callers reach one Worker's socket, declaring what routes to it. */
  readonly url: (
    ingress: Ingress,
    socket: Omit<PoolSocket, "route">,
  ) => Effect.Effect<PoolRoute, never, Req>;
  /**
   * Declares the service that runs the nodes, and returns one of its
   * attributes: what runs once the nodes are rolled out depends on it.
   */
  readonly nodes: (nodes: PoolNodes<Ingress>) => Effect.Effect<Input<unknown>, never, Req>;
}): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | Req> =>
  Layer.effect(
    PoolHost,
    Effect.gen(function* () {
      const self = Option.getOrUndefined(yield* Effect.serviceOption(Self));
      const hostsSelf = self !== undefined && self.Type === WorkerTypeId;
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return {
          id: options.id,
          host: () => Effect.void,
          locate: (logicalId) => Effect.succeed({ name: logicalId, url: "" }),
        } satisfies PoolHost["Service"];
      }
      // Named up front, so a Worker knows its pool without depending on
      // the pool resource, whose bindings carry every Worker's description.
      const name = options.settings.name ?? (yield* stackDnsLabel(options.id, options.nameLength));
      // The bucket Layer the pool was given: it declared the bucket.
      const bucket = yield* ClusterBucket;
      const context = yield* Effect.context<Stack | Providers | Req>();
      const stopTimeout = options.settings.stopTimeout ?? 8;

      /** Where the Worker `logicalId` is on the pool: its name, port and address. */
      const locate = Effect.fn(function* (
        logicalId: string,
        props: { name?: string; port?: number },
      ) {
        const workerName = props.name ?? (yield* stackDnsLabel(logicalId));
        const socket = {
          name: workerName,
          port: props.port ?? (yield* portOf(workerName)),
        };
        const ingress = yield* options.ingress(name);
        const located = yield* options.url(ingress, socket);
        // workerd terminates TLS itself when the pool has a certificate.
        const route: PoolRoute =
          options.settings.tls === undefined
            ? located
            : {
                ...located,
                url: output(located.url).pipe(Output.map((url) => url.replace(/^http:/, "https:"))),
              };
        return { socket, ingress, route };
      });

      /** Place `worker` on the pool, bind where it is onto it, and declare the pool. */
      const deploy = (worker: Worker) => {
        const program = Effect.gen(function* () {
          const { socket, ingress, route } = yield* locate(
            worker.LogicalId,
            (worker.Props ?? {}) as { name?: string; port?: number },
          );
          yield* worker.bind`Pool`({
            placement: {
              pool: name,
              name: socket.name,
              port: socket.port,
              url: route.url as string,
              route: route.route as Record<string, string> | undefined,
            },
          });
          const pool = yield* Pool(options.id, { name });
          yield* pool.bind`${worker.LogicalId}`({ workers: [worker.description] });
          // A Worker published as a named deployment: `workerd deploy` sends
          // it to the bucket from here, and the nodes restart to serve it.
          if ((worker.Props as { deployment?: boolean } | undefined)?.deployment === true) {
            if (bucket.publishable !== true) {
              return yield* Effect.die(
                new DeploymentBucketUnreachable({
                  message:
                    `Workerd.Worker '${worker.LogicalId}' is published as a named deployment, and ` +
                    `${options.label} '${options.id}' keeps its cluster in a bucket the deploy can't ` +
                    `reach with keys. Give the pool a WorkerdCloudflare.R2Bucket or a ` +
                    `Workerd.ExternalBucket, or remove \`deployment\`.`,
                }),
              );
            }
            const files = yield* bundleDeployment(options.id, worker);
            const published = yield* WorkerDeployment(`${worker.LogicalId}Deployment`, {
              name: socket.name,
              dir: files.pipe(Output.map((each) => each.dir)),
              hash: files.pipe(Output.map((each) => each.hash)),
              bucket: output(bucket.url).pipe(
                Output.map((url) => `${url.replace(/\/+$/, "")}/${name}`),
              ),
              environment: bucket.environment as Record<string, string>,
            });
            yield* pool.bind`${worker.LogicalId}Deployment`({
              deployments: [{ name: socket.name, version: published.version as unknown as string }],
            });
          }
          const key = yield* Random(`${options.id}ClusterKey`, {
            bytes: 32,
          }) as unknown as Effect.Effect<Random, never, Providers>;
          // The Worker a deploy reaches the cluster's databases through.
          const admin = { name: ADMIN_WORKER, port: yield* portOf(`${name}-${ADMIN_WORKER}`) };
          const adminRoute = yield* options.url(ingress, admin);
          const adminToken = yield* Random(`${options.id}AdminToken`, {
            bytes: 32,
          }) as unknown as Effect.Effect<Random, never, Providers>;
          const adminRouting = Output.all(
            ...Object.entries(adminRoute.route ?? {}).map(([field, value]) =>
              output(value).pipe(Output.map((resolved) => [field, resolved] as const)),
            ),
          ).pipe(Output.map((entries) => Object.fromEntries(entries)));
          const stack = yield* Stack;
          // A bucket's environment may hold its credentials: those go with
          // the nodes' secrets, the rest with their plain environment.
          const bucketEnv = Output.all(
            ...Object.entries(bucket.environment).map(([variable, value]) =>
              output(value).pipe(Output.map((resolved) => [variable, resolved] as const)),
            ),
          );
          const nodes = yield* options.nodes({
            ingress,
            bucket,
            declared: [
              { ...socket, route },
              { ...admin, route: adminRoute },
            ],
            pool,
            name,
            clusterPort: CLUSTER_PORT,
            stopGracePeriod: stopTimeout + 12,
            sockets: Output.all(pool.workers, adminRouting).pipe(
              Output.map(([workers, route]) => [
                ...workers.map((each): PoolSocket => ({
                  name: each.name,
                  port: each.port,
                  route: each.route,
                })),
                { name: admin.name, port: admin.port, route },
              ]),
            ),
            program: yield* bundleProgram(
              options.id,
              pool,
              options.settings.version ?? DEFAULT_WORKERD_VERSION,
              admin,
              options.settings.tls?.certificate,
            ),
            environment: Output.all(output(bucket.url), bucketEnv, pool.deployments).pipe(
              Output.map(([url, entries, deployments]) => ({
                // The versions of the Workers published to the bucket: a
                // node reads them when it starts, so a new one restarts it.
                ...(deployments.length === 0
                  ? {}
                  : {
                      WORKERD_DEPLOYMENTS: deployments
                        .map((each) => `${each.name}@${each.version}`)
                        .join(","),
                    }),
                ...Object.fromEntries(
                  entries.filter(
                    (entry): entry is readonly [string, string] => typeof entry[1] === "string",
                  ),
                ),
                ALCHEMY_STACK_NAME: stack.name,
                ALCHEMY_STAGE: stack.stage,
                // Under the pool's own name: pools that share a bucket are
                // clusters of their own.
                WORKERD_CLUSTER_BUCKET: `${url.replace(/\/+$/, "")}/${name}`,
                WORKERD_CLUSTER_STOP_TIMEOUT_MS: String(stopTimeout * 1000),
              })),
            ),
            secrets: Output.all(key.text, bucketEnv, pool.workers, adminToken.text).pipe(
              Output.map(([text, entries, workers, token]) => ({
                [secretVariable(ADMIN_WORKER, ADMIN_TOKEN_BINDING)]: token,
                ...(options.settings.tls === undefined
                  ? {}
                  : {
                      // As base64: a PEM's line breaks don't survive every
                      // platform's environment.
                      [TLS_KEY_VARIABLE]: Redacted.make(
                        Buffer.from(
                          Redacted.value(options.settings.tls.privateKey),
                          "utf8",
                        ).toString("base64"),
                      ),
                    }),
                ...Object.fromEntries(
                  entries.filter((entry): entry is readonly [string, Redacted.Redacted<string>] =>
                    Redacted.isRedacted(entry[1]),
                  ),
                ),
                ...Object.fromEntries(
                  workers.flatMap((each) =>
                    Object.entries(each.secrets).map(([binding, value]) => [
                      secretVariable(each.name, binding),
                      value,
                    ]),
                  ),
                ),
                // workerd wants at least 32 bytes of text: the hex of 32 is 64.
                WORKERD_CLUSTER_KEY: text,
              })),
            ),
          });
          // After the nodes: a database exists once a node serves it.
          yield* DatabaseMigrations(`${options.id}Migrations`, {
            url: adminRoute.url as string,
            token: adminToken.text as unknown as Redacted.Redacted<string>,
            nodes,
            databases: pool.workers.pipe(
              Output.map(migratedDatabases),
            ) as unknown as DatabaseMigrationsTarget[],
          });
        });
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the file system and path services are the Stack's own, which `context` carries
        return program.pipe(Effect.provide(context), Effect.orDie) as Effect.Effect<void>;
      };

      // The generic `Self` is the runtime whose Construction phase is
      // running. When it is a Worker, the pool was provided to that
      // Worker's own Effect: it hosts the Worker once the phase has run.
      // A plain Worker has no phase: its declaration reads `host`.
      if (hostsSelf) {
        yield* (
          self as unknown as { RuntimeContext?: WorkerdRuntimeContext } & WorkerdRuntimeContext
        ).registerPool(deploy);
      }

      return {
        id: options.id,
        host: deploy,
        locate: (logicalId, props = {}) =>
          locate(logicalId, props).pipe(
            Effect.map(({ socket, route }) => ({ name: socket.name, url: route.url })),
            Effect.provide(context),
          ) as Effect.Effect<{ name: string; url: Input<string> }>,
      } satisfies PoolHost["Service"];
    }),
  );

/** The variable a node reads the pool's TLS private key from. */
const TLS_KEY_VARIABLE = "WORKERD_TLS_PRIVATE_KEY";

/** The databases of a pool's Workers that declared migrations, once each, by name. */
const migratedDatabases = (
  workers: ReadonlyArray<WorkerDescription>,
): DatabaseMigrationsTarget[] => {
  const targets = new Map<string, DatabaseMigrationsTarget>();
  for (const worker of workers) {
    for (const binding of worker.bindings) {
      if (binding.type === "d1" && binding.migrations != null) {
        targets.set(binding.database, { database: binding.database, ...binding.migrations });
      }
    }
  }
  return [...targets.values()].sort((a, b) => a.database.localeCompare(b.database));
};

const exportClass = (name: string, base: string, local: string) =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
    ? `export class ${name} extends ${base} {}`
    : `const ${local} = class extends ${base} {};\nexport { ${local} as ${JSON.stringify(name)} };`;

/** The entry a pool generates for an Effect Worker: its bridges, over the user's module. */
const virtualEntry =
  (worker: WorkerDescription, stack: { name: string; stage: string }) => (importPath: string) => {
    const migrations = Object.keys(worker.sqlMigrations ?? {}).length > 0;
    const classes =
      worker.durableObjects.length === 0
        ? []
        : [
            "const DurableObjectBridge = makeDurableObjectBridge(DurableObject, meta);",
            ...worker.durableObjects.map((object, i) =>
              exportClass(
                object.className,
                `DurableObjectBridge(${JSON.stringify(object.className)})`,
                `DurableObjectClass${i}`,
              ),
            ),
          ];
    const workflows =
      worker.workflows.length === 0
        ? []
        : [
            "const WorkflowBridge = makeWorkflowBridge(WorkflowEntrypoint, meta);",
            ...worker.workflows.map((workflow, i) =>
              exportClass(
                workflow.className,
                `WorkflowBridge(${JSON.stringify(workflow.className)})`,
                `WorkflowClass${i}`,
              ),
            ),
          ];
    const hasDoClasses = classes.length > 0;
    const hasWorkflows = workflows.length > 0;
    return [
      `import { WorkerEntrypoint${hasDoClasses ? ", DurableObject" : ""}${hasWorkflows ? ", WorkflowEntrypoint" : ""} } from "cloudflare:workers";`,
      `import { makeWorkerBridge${hasDoClasses ? ", makeDurableObjectBridge" : ""}${hasWorkflows ? ", makeWorkflowBridge" : ""}${migrations ? ", withSqlMigrations" : ""} } from "@alchemy.run/workerd/Bridge";`,
      `import entrypoint from ${JSON.stringify(importPath)};`,
      "",
      "const meta = {",
      `  entrypoint: ${
        migrations
          ? `withSqlMigrations(entrypoint, ${JSON.stringify(worker.sqlMigrations)})`
          : "entrypoint"
      },`,
      `  stack: { name: ${JSON.stringify(stack.name)}, stage: ${JSON.stringify(stack.stage)} },`,
      "};",
      "",
      "export default makeWorkerBridge(WorkerEntrypoint, meta);",
      "",
      ...classes,
      ...workflows,
      "",
    ].join("\n");
  };

interface BundleOptions extends Shared.WorkerBundleOptions {
  readonly worker: WorkerDescription;
}

const WorkerBundle = Shared.makeWorkerBundle<BundleOptions>({
  // Loaded lazily, so importing a pool never loads rolldown's native binding.
  loadCompatPlugins: () =>
    import("@alchemy.run/cloudflare-runtime/rolldown").then((module) => module.default),
  virtualEntry: (options) =>
    options.worker.external ? undefined : virtualEntry(options.worker, options.stack),
});

const moduleType = (file: Bundle.BundleFile): WorkerModule["type"] | undefined => {
  if (file.type === "Text") return "text";
  if (file.type === "Data") return "data";
  if (file.type === "CompiledWasm") return "wasm";
  const ext = file.path.slice(file.path.lastIndexOf("."));
  switch (ext) {
    case ".mjs":
    case ".js":
      return "esModule";
    case ".cjs":
      return "commonJsModule";
    case ".wasm":
      return "wasm";
    case ".json":
      return "json";
    case ".txt":
    case ".html":
    case ".sql":
      return "text";
    // A source map is no module: workerd has nothing to load it as.
    case ".map":
      return undefined;
    default:
      return "data";
  }
};

const dockerfile = (
  version: string,
  sockets: ReadonlyArray<number>,
) => `# The workerd binary, from its own image.
FROM docker.io/cloudflare/workerd:${version} AS workerd

# Node runs the launcher, which finds this node's cluster address and then
# runs workerd. The workerd binary is built for this Debian release.
FROM node:24-trixie-slim
COPY --from=workerd /usr/local/bin/workerd /usr/local/bin/workerd
# The certificate authorities workerd trusts when it reaches the bucket.
COPY --from=workerd /etc/ssl/certs/ /etc/ssl/certs/
WORKDIR /app
# Owned by the node's user: the launcher writes the configuration it fills in
# from the environment beside the original.
COPY --chown=node:node . /app/
RUN chown node:node /app
RUN mkdir -p ${DATA_DIR} && chown -R node:node ${DATA_DIR}
USER node
ENV NODE_ENV=production
EXPOSE ${[CLUSTER_PORT, ...sockets].join(" ")}
ENTRYPOINT ["node", "/app/launch.mjs"]
`;

/** A Worker is published as a named deployment on a pool whose bucket the deploy can't reach. */
export class DeploymentBucketUnreachable extends Data.TaggedError(
  "Workerd.DeploymentBucketUnreachable",
)<{
  readonly message: string;
}> {}

/**
 * Bundle one Worker as a named deployment: its modules and a
 * `deployment.capnp` that holds its service alone, in a directory of its
 * own, with a hash of what was written.
 */
const bundleDeployment = Effect.fn(function* (id: string, worker: Worker) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stack = yield* Stack;
  const root = path.resolve(
    yield* dotAlchemyDirectory,
    "workerd",
    `${yield* stackDnsLabel(id)}-deployments`,
  );
  return Output.mapEffect((description: WorkerDescription) =>
    Effect.gen(function* () {
      const dir = path.join(root, description.name);
      yield* fs.remove(dir, { recursive: true, force: true });
      yield* fs.makeDirectory(dir, { recursive: true });
      const bundler = yield* WorkerBundle;
      const modules: WorkerModule[] = [];
      const hashes: string[] = [];
      if (description.main !== undefined) {
        const bundle = yield* bundler.build({
          id: description.id,
          main: description.main,
          compatibility: description.compatibility,
          entry: { kind: description.external ? "external" : "effect" },
          stack: { name: stack.name, stage: stack.stage },
          extraOptions: description.build,
          worker: description,
        });
        hashes.push(bundle.hash);
        for (const file of bundle.files) {
          const type = moduleType(file);
          if (type === undefined) continue;
          const relative = path.join("workers", description.name, file.path);
          const target = path.join(dir, relative);
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* typeof file.content === "string"
            ? fs.writeFileString(target, file.content)
            : fs.writeFile(target, file.content);
          modules.push({ name: file.path, type, path: relative });
        }
      }
      const config = deploymentConfig(
        {
          name: description.name,
          port: description.port,
          compatibilityDate: description.compatibility.date,
          compatibilityFlags: description.compatibility.flags,
          modules,
          bindings: description.bindings,
          durableObjects: description.durableObjects,
          crons: description.crons,
          tails: description.tails,
          streamingTails: description.streamingTails,
          outbound: description.outbound,
          queueConsumers: description.queueConsumers,
          workflows: description.workflows,
        },
        { dataDir: DATA_DIR, clustered: true },
      );
      yield* fs.writeFileString(path.join(dir, "deployment.capnp"), config);
      hashes.push(config);
      const hash = yield* Effect.sync(() =>
        createHash("sha256").update(hashes.join("\n")).digest("hex").slice(0, 16),
      );
      return { dir, hash };
    }).pipe(Effect.orDie),
  )(worker.description as unknown as Output.Output<WorkerDescription>);
});

/**
 * Bundle every Worker the pool hosts and write the node image's build
 * context into a directory of its own, once the pool knows its Workers,
 * and resolve to the directory.
 */
const bundleProgram = Effect.fn(function* (
  id: string,
  pool: Pool,
  version: string,
  admin: { readonly name: string; readonly port: number },
  tls: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stack = yield* Stack;
  const dir = path.resolve(yield* dotAlchemyDirectory, "workerd", yield* stackDnsLabel(id));
  return Output.mapEffect((workers: WorkerDescription[]) =>
    Effect.gen(function* () {
      yield* fs.remove(dir, { recursive: true, force: true });
      yield* fs.makeDirectory(dir, { recursive: true });
      const bundler = yield* WorkerBundle;
      const hashes: string[] = [version];
      const specs: WorkerSpec[] = [];
      for (const worker of workers) {
        const modules: WorkerModule[] = [];
        // A deployment's code is in the bucket: the image holds none of it,
        // so a change to it builds no image.
        if (worker.main !== undefined && !worker.deployment) {
          const bundle = yield* bundler.build({
            id: worker.id,
            main: worker.main,
            compatibility: worker.compatibility,
            entry: { kind: worker.external ? "external" : "effect" },
            stack: { name: stack.name, stage: stack.stage },
            extraOptions: worker.build,
            worker,
          });
          hashes.push(bundle.hash);
          for (const file of bundle.files) {
            const type = moduleType(file);
            if (type === undefined) continue;
            const relative = path.join("workers", worker.name, file.path);
            const target = path.join(dir, relative);
            yield* fs.makeDirectory(path.dirname(target), { recursive: true });
            yield* typeof file.content === "string"
              ? fs.writeFileString(target, file.content)
              : fs.writeFile(target, file.content);
            modules.push({ name: file.path, type, path: relative });
          }
        }
        let assets: WorkerSpec["assets"];
        if (worker.assets !== undefined) {
          const relative = path.join("assets", worker.name);
          yield* fs.copy(path.resolve(worker.assets.directory), path.join(dir, relative));
          const file = (name: string) =>
            fs
              .readFileString(path.resolve(worker.assets!.directory, name))
              .pipe(Effect.orElseSucceed(() => undefined));
          assets = {
            directory: `/app/${relative}`,
            config: {
              html_handling: worker.assets.htmlHandling,
              not_found_handling: worker.assets.notFoundHandling,
              run_worker_first: worker.assets.runWorkerFirst,
              headers: yield* file("_headers"),
              redirects: yield* file("_redirects"),
              ignore: yield* file(".assetsignore"),
            },
          };
        }
        specs.push({
          name: worker.name,
          port: worker.port,
          compatibilityDate: worker.compatibility.date,
          compatibilityFlags: worker.compatibility.flags,
          modules,
          bindings: worker.bindings,
          durableObjects: worker.durableObjects,
          crons: worker.crons,
          tails: worker.tails,
          streamingTails: worker.streamingTails,
          outbound: worker.outbound,
          queueConsumers: worker.queueConsumers,
          workflows: worker.workflows,
          deployment: worker.deployment,
          assets,
        });
      }
      // The admin Worker binds the databases that declared migrations.
      const migrated = migratedDatabases(workers);
      yield* fs.makeDirectory(path.join(dir, "admin"), { recursive: true });
      yield* fs.writeFileString(path.join(dir, "admin", "admin.mjs"), ADMIN_MODULE);
      hashes.push(ADMIN_MODULE);
      specs.push({
        name: admin.name,
        port: admin.port,
        compatibilityDate: DEFAULT_COMPATIBILITY_DATE,
        compatibilityFlags: ["nodejs_compat"],
        modules: [{ name: "admin.mjs", type: "esModule", path: "admin/admin.mjs" }],
        bindings: [
          ...migrated.map((each, index): WorkerBinding => ({
            type: "d1",
            name: `DB_${index}`,
            database: each.database,
          })),
          {
            type: "json",
            name: ADMIN_DATABASES_BINDING,
            json: Object.fromEntries(migrated.map((each, index) => [each.database, `DB_${index}`])),
          },
          { type: "secret_text", name: ADMIN_TOKEN_BINDING },
        ],
        durableObjects: [],
        crons: [],
        queueConsumers: [],
        workflows: [],
      });
      for (const duplicate of duplicateConsumers(specs)) {
        return yield* Effect.die(
          new Error(
            `Queue '${duplicate.queue}' has two consumers, '${duplicate.workers[0]}' and ` +
              `'${duplicate.workers[1]}'. A queue delivers to one Worker.`,
          ),
        );
      }
      const { config, dirs } = poolConfig(specs, {
        dataDir: DATA_DIR,
        clustered: true,
        // The admin Worker stays plain HTTP: a load balancer's health check
        // and the deploy's migrations reach it.
        tls:
          tls === undefined
            ? undefined
            : { certificate: tls, privateKeyVariable: TLS_KEY_VARIABLE, plain: [admin.name] },
      });
      const files = {
        "config.capnp": config,
        "launch.mjs": LAUNCHER,
        "manifest.json": JSON.stringify(
          { dataDir: DATA_DIR, dirs, clustered: true, clusterPort: CLUSTER_PORT },
          null,
          2,
        ),
        Dockerfile: dockerfile(
          version,
          specs.map((spec) => spec.port),
        ),
      };
      for (const [name, content] of Object.entries(files)) {
        yield* fs.writeFileString(path.join(dir, name), content);
        hashes.push(content);
      }
      const hash = yield* Effect.sync(() =>
        createHash("sha256").update(hashes.join("\n")).digest("hex").slice(0, 16),
      );
      return { dir, hash };
    }).pipe(Effect.orDie),
  )(pool.workers);
});
