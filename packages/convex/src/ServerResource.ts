import * as Output from "alchemy/Output";
import { Platform, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { type BaseRuntimeContext, packEnvValueKeepRedacted } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { runtimeContext } from "./internal/runtime.ts";
import {
  definition,
  type Child,
  type Owner,
  type Definition,
  type DefinitionProps,
  type Registration,
  type ServerFunction,
  type ServerHttp,
} from "./internal/server/definition.ts";
import type {
  DirectoryProps,
  PushTargetInput,
  ServerOptions,
  ServerPush,
} from "./internal/serverPush.ts";
import type { Providers } from "./Providers.ts";

export type {
  ServerFunction,
  ServerFunctions,
  ServerSource,
} from "./internal/server/definition.ts";

export interface ServerProps<
  Fns extends readonly ServerFunction[] = readonly ServerFunction[],
  Children extends readonly Child[] = readonly Child[],
  H extends ServerHttp = ServerHttp,
>
  extends DefinitionProps<Fns, Children, H>, ServerOptions {
  /** Extra deployment variables, separate from those read by Layer constructors. */
  readonly env?: Record<string, string | Redacted.Redacted<string>>;
}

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

/** Values supplied by the stack override the declared server's environment defaults. */
export type ServerTargetInput = PushTargetInput & Pick<ServerProps, "env">;

/** Where a server's functions go: a Convex deployment or a self-hosted backend. */
export class ServerTarget extends Context.Service<ServerTarget, ServerTargetInput>()(
  "Convex.ServerTarget",
) {}

/**
 * Push a server's functions to `target`.
 *
 * ```typescript
 * const deployment = yield* Convex.Deployment("Deployment", { project, type: "dev" });
 * yield* Effect.gen(function* () { return yield* Press; }).pipe(
 *   Effect.provide(PressLive), Convex.deployTo({ deployment }),
 * );
 * ```
 */
export const deployTo =
  (target: ServerTargetInput) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, Exclude<R, ServerTarget>> =>
    Effect.provideService(self, ServerTarget, target);

const createRuntimeContext = (id: string): BaseRuntimeContext => {
  const env: Record<string, Output.Output<string | Redacted.Redacted<string>>> = {};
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
    serve: (_fetch, options) => {
      if (globalThis.__ALCHEMY_RUNTIME__) return Effect.void;
      const entry = options?.shape?.entry;
      if (!(entry instanceof ServerEntry)) {
        return Effect.die(new Error(`Convex.Server "${id}" has no registration.`));
      }
      return Effect.promise(() => import("./internal/server/deploy.ts")).pipe(
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the stack that yields the server provides what the push needs
        Effect.flatMap(({ deploy }) => deploy(entry.server, entry.registration, env)),
      );
    },
    exports: Effect.succeed({}),
  };
};

/** The engine-facing Platform behind {@link Server}. */
export const ServerPlatform: Platform<Server, any, unknown, BaseRuntimeContext> = Platform(
  "Convex.Server",
  { createRuntimeContext },
);

class ServerEntry {
  constructor(
    readonly server: ServerProps & Definition,
    readonly registration: Registration,
  ) {}
}

export type ServerDeclaration<
  Name extends string,
  Fns extends readonly ServerFunction[],
  Children extends readonly Child[],
  H extends ServerHttp = never,
> = ReturnType<typeof definition<Name, Fns, Children, H>> & {
  readonly kind: "server";
  [Symbol.iterator](): Effect.EffectIterator<
    Effect.Effect<Server, never, Owner<Name, Fns> | Providers | ServerTarget>
  >;
  deploy(target: ServerTargetInput): Effect.Effect<Server, never, Owner<Name, Fns> | Providers>;
};

/** A conventional Convex project supplies its own implementations and generated API. */
const fromDirectory = (id: string, props: DirectoryProps) => ({
  deploy: (target: PushTargetInput): Effect.Effect<ServerPush, never, Providers> => {
    // Alchemy folds this branch at bundle time. The directory builder uses Node APIs.
    if (globalThis.__ALCHEMY_RUNTIME__)
      return Effect.die(new Error("Deploy a Convex project from the stack."));
    if (props.rootDir === undefined)
      return Effect.die(new Error("Convex.Server.fromDirectory requires rootDir."));
    return Effect.promise(() => import("./internal/serverPush.ts")).pipe(
      Effect.flatMap(({ push }) => push(id, { ...props, ...target })),
    );
  },
});

/**
 * Declare the server separately from the Layer that implements it. Export the
 * declaration by name and the registration Layer as the default export of main.
 * Merge function handlers, HTTP action Layers and local component implementations.
 * For a single implementation pass its Layer directly. Use `Layer.empty`
 * for a server with no handlers or local components. The deploy stops if a
 * Layer implements something that the declaration does not list.
 *
 * ```typescript
 * export const Press = Convex.Server("Press", {
 *   functions: [Read], components: [Archive],
 * });
 * export default Press.make(
 *   { main: import.meta.url },
 *   Layer.mergeAll(ReadLive, ArchiveLive),
 * );
 *
 * // In the stack, import Press and its default Layer, PressLive.
 * yield* Press.deploy({ deployment }).pipe(Effect.provide(PressLive));
 * ```
 *
 * An action whose Layer provides `{ main, runtime: "node", handler }` runs in
 * Convex's Node.js runtime. See {@link Action}.
 *
 * A conventional Convex project keeps its generated client types.
 * No handler Layer is required.
 * ```typescript
 * const backend = Convex.Server.fromDirectory("Server", { rootDir: "." });
 * yield* backend.deploy({ deployment });
 * ```
 *
 * @resource
 */
export const Server = Object.assign(
  <
    const Name extends string,
    const Fns extends readonly ServerFunction[],
    const Children extends readonly Child[] = readonly [],
    H extends ServerHttp = never,
  >(
    id: Name,
    props: ServerProps<Fns, Children, H>,
  ): ServerDeclaration<Name, Fns, Children, H> => {
    const declared = definition(id, props);
    const program: Effect.Effect<
      Server,
      never,
      typeof declared.registration.Identifier | Providers | ServerTarget
    > = Effect.flatMap(declared.registration, (registration) => {
      if (!registration.source?.main)
        return Effect.die(new Error(`Convex.Server "${id}" needs \`main: import.meta.url\`.`));
      return ServerPlatform(
        id,
        { main: registration.source.main },
        Effect.succeed({ entry: new ServerEntry({ ...props, ...declared }, registration) }),
      );
    });
    // The declaration stays a plain value. Only the deployment runs as an Effect.
    return {
      ...declared,
      kind: "server",
      [Symbol.iterator]: () => program[Symbol.iterator](),
      deploy: (target: ServerTargetInput) => program.pipe(deployTo(target)),
    };
  },
  { fromDirectory },
);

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
