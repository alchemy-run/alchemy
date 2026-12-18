import * as Output from "alchemy/Output";
import { Platform, type PlatformProps, type PlatformServices } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import {
  type BaseRuntimeContext,
  packEnvValueKeepRedacted,
  type RuntimeContext,
} from "alchemy/RuntimeContext";
import type { ConfigError } from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import type * as Redacted from "effect/Redacted";
import type { AnyComponent } from "./Component.ts";
import type { CronJob } from "./CronJob.ts";
import type { FunctionDeclaration } from "./Function.ts";
import type { FunctionsTargetInput } from "./Functions.ts";
import type { ServedHttp } from "./Http.ts";
import { runtimeContext } from "./internal/runtime.ts";
import type { Providers } from "./Providers.ts";
import type { SchemaInput } from "./Table.ts";

/** A declared function: a class made with `Convex.Query`, `Convex.Mutation` or `Convex.Action`. */
export type ServerFunction = FunctionDeclaration & Context.Key<any, any>;

export interface ServerProps<
  Fns extends ReadonlyArray<ServerFunction> = ReadonlyArray<ServerFunction>,
> {
  /** Pass `import.meta.url`. The file's default export must be this server. */
  readonly main: string;
  /**
   * The declared functions. A push replaces all functions, so list every
   * function to keep. The server's Layer implements each one.
   */
  readonly functions: Fns;
  /** The tables of the app. */
  readonly schema?: SchemaInput;
  /** Every scheduled job, made with `Convex.cronJob`. Its function must be in `functions`. */
  readonly crons?: ReadonlyArray<CronJob<Fns[number]["path"]>>;
  /** Effect routes or a Convex router, through `Convex.http({ main: import.meta.url }, routes)`. */
  readonly http?: ServedHttp;
  /** Each component that the app mounts. */
  readonly components?: ReadonlyArray<AnyComponent>;
  /** Environment variables for the deployment, beside the `Config` that the Layers read. */
  readonly env?: Record<string, string | Redacted.Redacted<string>>;
}

/** Where a server keeps its props: on the value its file exports, and on the shape it serves. @internal */
export const ServerDefinition = Symbol.for("@alchemy.run/convex/ServerDefinition");

/** The functions of a server, which `Convex.api` types a client from. */
export interface ServerFunctions<Fns extends ReadonlyArray<ServerFunction>> {
  readonly [ServerDefinition]: ServerProps<Fns>;
}

/**
 * The props a server keeps. Inside Convex `main` is undefined: Convex has no
 * `import.meta`, and only the deploy reads it.
 * @internal
 */
export const definitionOf = (value: unknown): ServerProps | undefined => {
  const props = Predicate.hasProperty(value, ServerDefinition)
    ? value[ServerDefinition]
    : undefined;
  if (!Predicate.hasProperty(props, "functions") || !Array.isArray(props.functions))
    return undefined;
  const main =
    Predicate.hasProperty(props, "main") && typeof props.main === "string" ? props.main : "";
  return { ...props, main, functions: props.functions };
};

export interface ServerAttributes {
  /** The URL of the deployment, once the functions are pushed. Clients connect to it. */
  url: string;
  /** Where the HTTP routes answer, once the functions are pushed. Absent for a self-hosted backend. */
  siteUrl: string | undefined;
}

/** What the state keeps of a server: the declarations stay in its file. */
export interface ServerResourceProps extends PlatformProps {
  main: string;
}

export interface Server extends Resource<
  "Convex.Server",
  ServerResourceProps,
  ServerAttributes,
  ServerAttributes,
  Providers
> {}

/** Where a server's functions go: a Convex deployment or a self-hosted backend. */
export class ServerTarget extends Context.Service<ServerTarget, FunctionsTargetInput>()(
  "Convex.ServerTarget",
) {}

/**
 * Push a server's functions to `target`.
 *
 * ```typescript
 * const deployment = yield* Convex.Deployment("Deployment", { project, type: "dev" });
 * yield* Backend.pipe(Convex.deployTo({ deployment }));
 * ```
 */
export const deployTo =
  (target: FunctionsTargetInput) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, Exclude<R, ServerTarget>> =>
    Effect.provideService(self, ServerTarget, target);

const createRuntimeContext = (id: string): BaseRuntimeContext => {
  const env: Record<string, Output.Output<string | Redacted.Redacted<string>>> = {};
  let shape: Record<string, unknown> = {};
  return {
    Type: "Convex.Server",
    id,
    env,
    get: (key) => runtimeContext.get(key),
    set: (key, output) =>
      Effect.sync(() => {
        env[key] = Output.map(output, packEnvValueKeepRedacted);
        return key;
      }),
    // A server with only tables still pushes.
    alwaysServe: true,
    // At deploy the Layer has run, so `env` holds every `Config` it read.
    serve: (_fetch, options) => {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return Effect.sync(() => {
          shape = options?.shape ?? {};
        });
      }
      const props = definitionOf(options?.shape);
      if (props === undefined || props.main === "") {
        return Effect.die(new Error(`Convex.Server "${id}" needs \`main: import.meta.url\`.`));
      }
      return Effect.promise(() => import("./internal/server/deploy.ts")).pipe(
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the stack that yields the server provides what the push needs
        Effect.flatMap(({ deploy }) => deploy(id, props, env)),
      );
    },
    exports: Effect.sync(() => ({ shape })),
  };
};

/** The engine-facing Platform behind {@link Server}. */
export const ServerPlatform: Platform<Server, any, unknown, BaseRuntimeContext> = Platform(
  "Convex.Server",
  { createRuntimeContext },
);

/**
 * A Convex backend in one file: the declared functions, the tables, the
 * jobs and the routes, and one Layer that implements every function. Export
 * it as the file's default. A function without an implementation is a type
 * error.
 *
 * Alchemy builds the Layer at deploy, inside the resource. Each `Config` it
 * reads becomes a variable of the deployment, and its bindings resolve.
 *
 * Alchemy bundles the file twice: once for Convex's default runtime, and
 * once for its Node.js runtime, which runs the actions declared with
 * `runtime: "node"`. Keep Node.js code in files named `*.node.ts` that
 * export only Layers. The default runtime's bundle leaves them out.
 *
 * ```typescript
 * // src/Backend.ts
 * export default Convex.Server(
 *   "Press",
 *   { main: import.meta.url, functions: [Submit, Read, PrintEdition], schema: [Headlines] },
 *   Layer.mergeAll(SubmitLive, ReadLive, PrintEditionLive),
 * );
 *
 * // alchemy.run.ts
 * yield* Backend.pipe(Convex.deployTo({ deployment }));
 * ```
 *
 * @resource
 */
export const Server = <const Fns extends ReadonlyArray<ServerFunction>, R = never>(
  id: string,
  props: ServerProps<Fns>,
  layer: Layer.Layer<Fns[number]["Identifier"], ConfigError, R>,
): Effect.Effect<
  Server,
  never,
  Providers | ServerTarget | Exclude<R, PlatformServices | RuntimeContext>
> &
  ServerFunctions<Fns> => {
  const served = ServerPlatform(
    id,
    { main: props.main },
    Effect.gen(function* () {
      const shape: Record<string | symbol, unknown> = { [ServerDefinition]: props };
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the signature types the Layer against every declaration
      for (const fn of props.functions) shape[fn.path] = yield* Effect.service(fn);
      return shape;
    }).pipe(Effect.provide(layer)),
  );
  return Object.assign(served, { [ServerDefinition]: props });
};

export const ServerProvider = () =>
  Provider.succeed(ServerPlatform, {
    // The push binds the URLs, so they are known only once it succeeded.
    reconcile: ({ id, bindings }) => {
      const pushed = bindings.at(-1)?.data;
      return pushed === undefined
        ? Effect.die(new Error(`Convex.Server "${id}" was not pushed.`))
        : Effect.succeed(pushed);
    },
    delete: () => Effect.void,
  });
