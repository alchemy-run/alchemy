/**
 * What every pool Layer shares, whatever runs its pool: register the
 * entity whose Construction phase is running with the pool resource, bind
 * what callers need onto the entity, and bundle every class the pool hosts
 * into one Node program. A host only declares the service that runs it.
 *
 * @internal
 */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import * as Bundle from "alchemy/Bundle/Bundle";
import {
  externalizeInstalled,
  normalizeInstallTargets,
  resolvePackageInstallIdentity,
  type PackageInstall,
} from "alchemy/Bundle/InstalledPackages";
import { findCwdForBundle } from "alchemy/Bundle/TempRoot";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { splitEnvStrings } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import { Stack } from "alchemy/Stack";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { DATABASE_MAX_CONNECTIONS, Database, type DatabaseShape } from "../Database.ts";
import { shardGroupKey, type Entity } from "../Entity.ts";
import { Pool, type PoolEntity, type PoolEnvironment } from "../Pool.ts";
import type { Providers } from "../Providers.ts";
import { GATEWAY_PORT, RUNNER_PORT } from "./Gateway.ts";
import type { HostedClass, HostedEnvironment } from "./HostedRuntime.ts";
import { HOSTED_TYPES, shortLabel, stackDnsLabel } from "./Naming.ts";
import { PoolHost } from "./PoolHostService.ts";
import { SECRET_ENV, secretEnvironment } from "./SecretEnv.ts";

const VIRTUAL = "virtual:cluster-entities";

/** Resolve {@link VIRTUAL} to a module that imports every class the pool hosts. */
const entitiesPlugin = (entities: ReadonlyArray<PoolEntity>) => {
  const source = [
    ...entities.map(
      (entity, i) =>
        `import { ${entity.handler} as e${i} } from ${JSON.stringify(
          entity.module.startsWith("file:") ? fileURLToPath(entity.module) : entity.module,
        )};`,
    ),
    `export default [${entities
      .map((entity, i) => `{ name: ${JSON.stringify(entity.name)}, value: e${i} }`)
      .join(", ")}];`,
  ].join("\n");
  return [
    {
      name: "cluster-entities",
      resolveId: (id: string) => (id === VIRTUAL ? `\0${VIRTUAL}` : null),
      load: (id: string) => (id === `\0${VIRTUAL}` ? source : null),
    },
  ];
};

/** The pool was given a database whose network it cannot join. */
export class DatabaseNetworkMismatch extends Data.TaggedError("Cluster.DatabaseNetworkMismatch")<{
  readonly message: string;
}> {}

export interface PoolSettings {
  /**
   * The name the pool is known by. It is also the shard group the
   * entities they host are placed in.
   * @default ${stack}-${stage}-${id}
   */
  name?: string;
  /**
   * The shard groups an external program's entities use, which these
   * runners serve. Entities declared with Alchemy always use the pool's
   * own group.
   * @default ["default"]
   */
  shardGroups?: string[];
  /**
   * At most how many connections each runner holds to the cluster's
   * database, for the cluster's own work and the storage of the objects it
   * hosts. Every runner, old and new, holds them during a rollout, so keep
   * `2 × replicas × databaseConnections` (for every pool on the database)
   * under the database's `max_connections`.
   * @default 10 (the Postgres client's default)
   */
  databaseConnections?: number;
}

/** The variables a pool's settings give every runner it starts. */
export const settingsEnvironment = (settings: PoolSettings): Record<string, string> =>
  settings.databaseConnections === undefined
    ? {}
    : { [DATABASE_MAX_CONNECTIONS]: String(settings.databaseConnections) };

/** What a host needs to declare the service that runs the pool. */
export interface PoolNodes<Network, Gateway extends PoolGateway = PoolGateway> {
  /** What the host declared for the gateway (e.g. a load balancer to register with). */
  readonly gateway: Gateway;
  readonly database: DatabaseShape;
  readonly network: Network;
  readonly pool: Pool;
  /** The pool's name, a DNS label. */
  readonly name: string;
  /**
   * The bundled program: a directory holding `runner.mjs` with a
   * `Dockerfile`, and a hash of its
   * contents, which changes whenever the program does.
   */
  readonly program: Output.Output<{
    readonly dir: string;
    readonly hash: string;
  }>;
  /**
   * Environment every runner needs. Secrets stay Redacted unless the
   * host deploys them separately, in which case they are omitted.
   */
  readonly environment: Output.Output<PoolEnvironment>;
  /**
   * The runners' secrets, still Redacted, for a host to deploy through its
   * platform's secret store.
   */
  readonly secrets: Output.Output<RunnerSecrets>;
}

/** The secrets every runner reads from its environment. */
export interface RunnerSecrets {
  readonly CLUSTER_DATABASE_URL: Redacted.Redacted<string>;
  readonly CLUSTER_GATEWAY_TOKEN: Redacted.Redacted<string>;
  /**
   * Every other secret bound into the runners' environment (the gateway
   * token of an entity they call, a `Config.redacted` a class reads), as
   * one JSON object the runner loads at start.
   */
  readonly [SECRET_ENV]: Redacted.Redacted<string>;
}

/** What a host binds onto each entity so callers can reach the gateway. */
export interface PoolGateway {
  readonly url: Input<string>;
}

const output = <T>(value: Input<T>): Output.Output<T> =>
  (Output.isOutput(value) ? value : Output.literal(value)) as Output.Output<T>;

const installPackages = `COPY package.json /app/package.json
RUN npm install --omit=dev --no-fund --no-audit
`;

const runnerDockerfile = (install: boolean) => `FROM node:26-slim
WORKDIR /app
${install ? installPackages : ""}COPY *.mjs /app/
ENV NODE_ENV=production
EXPOSE ${RUNNER_PORT} ${GATEWAY_PORT}
ENTRYPOINT ["node", "/app/runner.mjs"]
`;

/** The Dockerfile every host builds the runner image from by default. */
export const RUNNER_DOCKERFILE = runnerDockerfile(false);

/**
 * A pool Layer: `network` narrows the database's network to the one this
 * host can join; `ownNetwork` is the network runners join when the
 * database is on none (a public URL, `Cluster.Database.fromUrl`);
 * `gateway` names where callers reach the pool; `nodes` declares the
 * service that runs them.
 */
export const makePoolLayer = <
  Network,
  Req,
  Gateway extends PoolGateway = PoolGateway,
  OwnReq = never,
>(options: {
  readonly label: string;
  readonly id: string;
  readonly settings: PoolSettings;
  readonly network: (database: DatabaseShape) => Network | undefined;
  /**
   * The network runners join when the database is on none: one the user
   * passed, or one the pool declares. Without it, such a database is refused.
   */
  readonly ownNetwork?: Effect.Effect<Network | undefined, never, OwnReq | Stack>;
  readonly expected: string;
  /** The longest runner name the host accepts. @default 63 */
  readonly nameLength?: number;
  /** The runner image's Dockerfile, when the host needs more than {@link RUNNER_DOCKERFILE}. */
  readonly dockerfile?: string;
  /** Packages the runner image installs beside the bundle. */
  readonly install?: PackageInstall;
  /**
   * Leave the runners' {@link RunnerSecrets} out of `environment`: the host
   * deploys them from `secrets` instead.
   * @default false
   */
  readonly secretsSeparately?: boolean;
  /** Where callers reach the gateway, declaring what it needs; before the pool's service. */
  readonly gateway: (name: string, network: Network) => Effect.Effect<Gateway, never, Req>;
  readonly nodes: (nodes: PoolNodes<Network, Gateway>) => Effect.Effect<void, never, Req>;
  /**
   * What the platform gives the Layers built for the classes the pool
   * hosts. `deploy` is read after `nodes` has run: what the runners run as,
   * so a binding grants that. `runner` is built on a runner: the
   * platform's own credentials.
   */
  readonly hostServices?: {
    readonly deploy?: Effect.Effect<Context.Context<never>>;
    readonly runner?: Layer.Layer<any, any>;
  };
}): Layer.Layer<PoolHost, never, Database | Stack | Providers | Req | OwnReq> =>
  Layer.effect(
    PoolHost,
    Effect.gen(function* () {
      const database = yield* Database;
      // What was provided to the pool, like an entity's RPC middleware,
      // goes with every class they host.
      const services = yield* Effect.context<never>();
      const self = Option.getOrUndefined(yield* Effect.serviceOption(Self));
      const hostsSelf = self !== undefined && HOSTED_TYPES.has(self.Type);
      if (globalThis.__ALCHEMY_RUNTIME__) {
        if (hostsSelf) yield* (self as unknown as HostedClass).provideServices(services);
        const scope = yield* Effect.scope;
        const runner = options.hostServices?.runner;
        return {
          host: (hosted) => hosted.provideServices(services),
          deployExternal: () => Effect.void,
          services:
            runner === undefined
              ? Effect.succeed(Context.empty() as Context.Context<never>)
              : (Layer.buildWithScope(runner, scope).pipe(Effect.orDie) as Effect.Effect<
                  Context.Context<never>
                >),
        } satisfies PoolHost["Service"];
      }
      const network =
        database.network === undefined
          ? options.ownNetwork === undefined
            ? undefined
            : yield* options.ownNetwork
          : options.network(database);
      if (network === undefined) {
        return yield* Effect.die(
          new DatabaseNetworkMismatch({
            message:
              database.network === undefined
                ? `${options.label} runs runners on ${options.expected}, and its database is on no network: pass the pool a \`network\`.`
                : `${options.label} runs runners on ${options.expected}, and its database is on a ${database.network.kind} network.`,
          }),
        );
      }
      // Named up front, so an entity knows its pool without depending on
      // the pool resource, whose bindings carry every entity's env.
      const name = options.settings.name ?? (yield* stackDnsLabel(options.id, options.nameLength));
      // A shard group only has to be unique within its database, and must
      // never be one an external program uses (usually `default`). Effect
      // Cluster stores `group:shard` in a 50-character column, so keep it short.
      const group = `alchemy:${yield* shortLabel(options.id, 32)}`;
      const gateway = yield* options.gateway(name, network);
      const context = yield* Effect.context<Stack | Providers | Req>();

      /** Put `hosted` on the pool, bind the gateway onto `resource`, and declare the pool. */
      const deploy = (hosted: PoolEntity, env: HostedEnvironment, resource: Entity) =>
        Effect.gen(function* () {
          const pool = yield* Pool(options.id, { name });
          const token = yield* Random(`${options.id}GatewayToken`, {
            bytes: 32,
          }) as unknown as Effect.Effect<Random, never, Providers>;
          // The hosting runners route the entity to its own shard group.
          // The same record the class's runtime context keeps: what is set
          // on it after this, by a Layer built for the class, still reaches
          // the runners.
          if (hosted.program === undefined) env[shardGroupKey(hosted.name)] = group;
          yield* pool.bind`${hosted.name}`({ entities: [hosted], env });
          // Alchemy entities live in the pool's own shard group; an
          // external program keeps the groups its entities use.
          const groups =
            hosted.program === undefined ? [group] : (options.settings.shardGroups ?? ["default"]);
          yield* database.shardGroups.bind`${name}`({ groups });
          // What callers need to reach the entity through the gateway.
          yield* resource.bind`Pool`({
            pool: group,
            gateway: gateway.url,
            token: token.text,
          });
          const stack = yield* Stack;
          const values = pool.env.pipe(Output.map(splitEnvStrings));
          const credentials = Output.all(output(database.url), token.text).pipe(
            Output.map(([url, tokenText]) => ({
              CLUSTER_DATABASE_URL: url,
              CLUSTER_GATEWAY_TOKEN: tokenText,
            })),
          );
          yield* options.nodes({
            gateway,
            database,
            network,
            pool,
            name,
            program: yield* bundleProgram(options.id, pool, options.dockerfile, options.install),
            environment: Output.all(values, credentials, database.shardGroups.groups).pipe(
              Output.map(([env, auth, allGroups]) => ({
                ...env.plain,
                ...(options.secretsSeparately ? {} : { ...env.secrets, ...auth }),
                ...settingsEnvironment(options.settings),
                ALCHEMY_STACK_NAME: stack.name,
                ALCHEMY_STAGE: stack.stage,
                ALCHEMY_PHASE: "runtime",
                CLUSTER_POOL: name,
                CLUSTER_SHARD_GROUPS: groups.join(","),
                CLUSTER_AVAILABLE_SHARD_GROUPS: allGroups.join(","),
              })),
            ),
            secrets: Output.all(credentials, values).pipe(
              Output.map(([auth, env]) => ({
                ...auth,
                [SECRET_ENV]: secretEnvironment(env.secrets),
              })),
            ),
          });
        }).pipe(Effect.provide(context));

      const host = (hosted: HostedClass) =>
        Effect.andThen(
          hosted.provideServices(services),
          hosted.registerPool((env) =>
            deploy(
              {
                name: hosted.LogicalId,
                module: hosted.Props.main,
                handler: hosted.Props.handler ?? "default",
              },
              env,
              hosted as unknown as Entity,
            ),
          ),
        );

      // The generic `Self` is the class whose phase is running. When it is
      // not hosted on runners, the pool was given an external entity,
      // which may be declared inside any runtime's Construction phase.
      if (hostsSelf) yield* host(self as unknown as HostedClass);

      return {
        host,
        services:
          options.hostServices?.deploy ?? Effect.succeed(Context.empty() as Context.Context<never>),
        deployExternal: ({ type, main, handler, program, resource }) =>
          // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- `bind` is typed `any`; what it needs is the providers in `context`
          deploy(
            { name: type, module: main, handler, program },
            {},
            resource,
          ) as Effect.Effect<void>,
      } satisfies PoolHost["Service"];
    }),
  );

const PROGRAM = "virtual:cluster-program";

/** Resolve {@link PROGRAM} to the external program's bundled source, as a string. */
const programPlugin = (source: string | undefined, installing: boolean) => [
  {
    name: "cluster-program",
    resolveId: (id: string) => (id === PROGRAM ? `\0${PROGRAM}` : null),
    load: (id: string) =>
      id === `\0${PROGRAM}`
        ? `export const directory = ${installing ? "import.meta.dirname" : "undefined"};
           export default ${JSON.stringify(source ?? "")};`
        : null,
  },
];

/** A runner entry beside this module: `runner` (Alchemy entities) or `external-runner`. */
const runnerEntry = (name: "runner" | "external-runner") =>
  fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? `./${name}.ts` : `./${name}.js`, import.meta.url),
  );

/**
 * Bundle the runner program and its Dockerfile into a directory of their
 * own, once the pool knows its classes, and resolve to the directory.
 */
const bundleProgram = Effect.fn(function* (
  id: string,
  pool: Pool,
  customDockerfile?: string,
  install?: PackageInstall,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.resolve(yield* dotAlchemyDirectory, "cluster", yield* stackDnsLabel(id));
  return Output.mapEffect((entities: PoolEntity[]) =>
    Effect.gen(function* () {
      const requested = yield* normalizeInstallTargets(install);
      const installing = Object.keys(requested).length > 0;
      const external = installing ? externalizeInstalled(requested, undefined) : undefined;
      if (
        installing &&
        customDockerfile !== undefined &&
        !customDockerfile.includes("package.json")
      ) {
        // Without the install step every runner would fail on its first import.
        return yield* Effect.die(
          new Error(
            `${id}: a custom dockerfile with build.install must COPY package.json into /app and run npm install`,
          ),
        );
      }
      const dockerfile = customDockerfile ?? runnerDockerfile(installing);
      yield* fs.remove(dir, { recursive: true, force: true });
      yield* fs.makeDirectory(dir, { recursive: true });
      // An external program is bundled on its own and embedded in the
      // runner, which writes it out and runs it as its own process: it reads
      // its settings from its environment when it loads, so it can't share
      // the runner's modules. One file, on every host.
      const program = entities.find((entity) => entity.program !== undefined)?.program;
      let programSource: string | undefined;
      if (program !== undefined) {
        const programDir = path.join(dir, "program");
        yield* Bundle.build(
          {
            input: path.resolve(program),
            external,
            platform: "node",
            resolve: { conditionNames: [...Bundle.NODE_CONDITION_NAMES] },
          },
          { dir: programDir, format: "esm", entryFileNames: "program.mjs", codeSplitting: false },
        );
        programSource = yield* fs.readFileString(path.join(programDir, "program.mjs"));
        yield* fs.remove(programDir, { recursive: true });
      }
      const runner = yield* Bundle.build(
        {
          input: runnerEntry(program === undefined ? "runner" : "external-runner"),
          external,
          platform: "node",
          resolve: { conditionNames: [...Bundle.NODE_CONDITION_NAMES] },
          plugins: [...entitiesPlugin(entities), ...programPlugin(programSource, installing)],
        },
        { dir, format: "esm", entryFileNames: "runner.mjs", codeSplitting: false },
      );
      const hashes = [runner.hash, dockerfile];
      if (installing) {
        // Versions come from the package of the external program, or of the
        // pool's first class. Overrides pin nested dependencies to the lockfile. The
        // lockfile fingerprint rides in the manifest: hosts hash the build
        // context's files, not this hash, and the manifest change also reruns
        // the image's npm install on a lockfile-only update.
        const entry = program ?? entities[0]?.module;
        const cwd =
          entry === undefined
            ? yield* Effect.sync(() => process.cwd())
            : yield* findCwdForBundle(
                path.resolve(entry.startsWith("file:") ? fileURLToPath(entry) : entry),
              );
        const identity = yield* resolvePackageInstallIdentity({ cwd, requested });
        const manifest = `${JSON.stringify(
          {
            private: true,
            type: "module",
            dependencies: identity.resolved,
            ...(Object.keys(identity.overrides).length === 0
              ? {}
              : { overrides: identity.overrides }),
            ...(identity.lockfile === undefined ? {} : { alchemyLockfile: identity.lockfile.hash }),
          },
          null,
          2,
        )}\n`;
        yield* fs.writeFileString(path.join(dir, "package.json"), manifest);
        hashes.push(manifest);
      }
      yield* fs.writeFileString(path.join(dir, "Dockerfile"), dockerfile);
      const hash = yield* Effect.sync(() =>
        createHash("sha256").update(hashes.join("\n")).digest("hex").slice(0, 16),
      );
      return { dir, hash };
    }).pipe(Effect.orDie),
  )(pool.entities);
});
