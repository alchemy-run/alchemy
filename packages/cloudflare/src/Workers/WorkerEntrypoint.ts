import type { Rpc } from "@cloudflare/workers-types";
import type { Input } from "alchemy/Input";
import { isResourceOfType } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { effectClass } from "alchemy/Util/effect";
import { EventLifetime } from "alchemy/Workers/EventLifetime";
import { HostedExport } from "alchemy/Workers/HostedExport";
import { FetcherSource } from "alchemy/Workers/Workerd/Fetcher";
import { ENTRYPOINT_WITH_PROPS, type EntrypointExport } from "alchemy/Workers/Workerd/WorkerBridge";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Tracer from "effect/Tracer";
import cloudflare_workers from "./cloudflare_workers.ts";
import { makeRpcStub } from "./Rpc.ts";
import { Worker, type WorkerEntrypoints, type WorkerShape } from "./Worker.ts";
import { bindWorkerSource } from "./WorkerBinding.ts";
import { type WorkerEnvironment, WorkerExecutionContext, WorkerTypeId } from "./WorkerRuntime.ts";

export type { EntrypointExport } from "alchemy/Workers/Workerd/WorkerBridge";

type WorkerEntrypointTypeId = "Cloudflare.WorkerEntrypoint";
const WorkerEntrypointTypeId: WorkerEntrypointTypeId = "Cloudflare.WorkerEntrypoint";

export interface WorkerEntrypointOptions {
  /**
   * Named entrypoint on the target Worker — the exported
   * `WorkerEntrypoint` class the binding calls. Omitted → the default
   * entrypoint (equivalent to binding the Worker directly, but with
   * {@link props} support).
   */
  entrypoint?: string;
  /**
   * Properties exposed to the target entrypoint via workerd's
   * `ctx.props`. Values accept `Output` references and resolve at deploy
   * time.
   *
   * Local dev (`alchemy dev`) delivers these today. On deployed Workers
   * the Cloudflare API's binding schema does not carry `props` yet, so
   * they are typed and plumbed but dropped at upload until the distilled
   * `workers` service adds the field.
   */
  props?: Record<string, Input<unknown>>;
}

/**
 * A service binding to an entrypoint of another Worker or of this Worker —
 * the value form accepted in an async Worker's `env`. See
 * {@link WorkerEntrypoint}.
 */
export interface WorkerEntrypointBinding<
  Entrypoint extends Rpc.WorkerEntrypointBranded | undefined = undefined,
> {
  /** Brand discriminating entrypoint bindings in `env` classification. */
  readonly kind: WorkerEntrypointTypeId;
  /** The target Worker resource, or `undefined` for this Worker itself. */
  readonly worker: Worker | undefined;
  /** Named entrypoint on the target, or `undefined` for the default. */
  readonly entrypoint: string | undefined;
  /** `ctx.props` delivered to the target entrypoint. */
  readonly props: Record<string, Input<unknown>> | undefined;
  /** Entry-point instance type used by `InferEnv`; absent at runtime. */
  readonly "~alchemy/entrypoint"?: Entrypoint;
}

/**
 * Bind an entrypoint of another Worker or of this Worker.
 *
 * Binding a Worker directly in `env` (`env: { TARGET: worker }`) targets
 * its *default* entrypoint. A Worker that exposes additional
 * `WorkerEntrypoint` classes — workerd treats every named class export of
 * an entry module as an entrypoint — is bound with `WorkerEntrypoint`,
 * which selects the class by name and can deliver `ctx.props` to it.
 *
 * ### Defining the Target Entrypoint
 * Export a class extending Cloudflare's native `WorkerEntrypoint` from
 * the target Worker's module. This `Api` class defines the RPC methods
 * that callers can invoke through a named service binding.
 *
 * **Example:** Export the Api class
 * ```typescript
 * // target/src/worker.ts
 * import { WorkerEntrypoint } from "cloudflare:workers";
 *
 * export class Api extends WorkerEntrypoint {
 *   async greet(name: string): Promise<string> {
 *     return `hello ${name}`;
 *   }
 * }
 *
 * export default {
 *   async fetch() {
 *     return new Response("ok");
 *   },
 * };
 * ```
 *
 * ### Binding a Named Entrypoint
 * Import the exported `Api` class as a type and select its named export
 * with `"Api"`. Pass its instance type (`Api`, not `typeof Api`) to get
 * Cloudflare's native `Service<Api>` RPC client. Without a type argument,
 * the binding is a bare `Fetcher`; the entrypoint name alone cannot
 * identify the class's type.
 *
 * **Example:** Bind and call the exported Api
 * ```typescript
 * // alchemy.run.ts
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import type { Api } from "./target/src/worker.ts";
 *
 * const target = yield* Cloudflare.Worker("Target", {
 *   main: "./target/src/worker.ts",
 * });
 *
 * const caller = yield* Cloudflare.Worker("Caller", {
 *   main: "./caller/src/worker.ts",
 *   env: {
 *     API: Cloudflare.WorkerEntrypoint<Api>(target, "Api"),
 *   },
 * });
 * ```
 *
 * ```typescript
 * // caller/src/worker.ts
 * import type { CallerEnv } from "../../alchemy.run.ts";
 *
 * export default {
 *   async fetch(request: Request, env: CallerEnv) {
 *     return new Response(await env.API.greet("alice"));
 *   },
 * };
 * ```
 *
 * ### Binding This Worker's Own Entrypoints
 * Leave out the Worker to bind an entrypoint of the Worker that declares
 * the binding (Wrangler's `services: [{ binding, service: <this worker>,
 * entrypoint }]`). The Worker's default export is `Cloudflare.Workers.Self`.
 *
 * **Example:** Bind this Worker's McpEntrypoint and default export
 * ```typescript
 * // alchemy.run.ts
 * import type { McpEntrypoint } from "./src/worker.ts";
 *
 * const api = yield* Cloudflare.Worker("Api", {
 *   main: "./src/worker.ts",
 *   env: {
 *     MCP: Cloudflare.WorkerEntrypoint<McpEntrypoint>("McpEntrypoint"),
 *     SELF: Cloudflare.Workers.Self,
 *   },
 * });
 * ```
 *
 * ```typescript
 * // src/worker.ts
 * export class McpEntrypoint extends WorkerEntrypoint {
 *   async fetch() {
 *     return new Response("mcp");
 *   }
 * }
 *
 * export default {
 *   fetch: (request: Request, env: WorkerEnv) => env.MCP.fetch(request),
 * };
 * ```
 *
 * ### Delivering ctx.props
 * The options form attaches properties the target reads from
 * `this.ctx.props` — workerd's per-binding configuration channel. `Output`
 * values resolve at deploy time. An Effect Worker reads them with
 * `yield* ctx.props` on `Cloudflare.WorkerExecutionContext`.
 *
 * **Example:** Entrypoint binding with props
 * ```typescript
 * env: {
 *   VENDOR: Cloudflare.WorkerEntrypoint(vendorWorker, {
 *     entrypoint: "Vendor",
 *     props: { baseUrl: site.url },
 *   }),
 * }
 * ```
 *
 * ### Declaring an Entrypoint in an Effect Worker
 * An Effect Worker's entry module is generated, so its named entrypoints
 * are declared like Durable Objects: a class whose Effect returns the
 * entrypoint's `fetch` and `connect` handlers and RPC methods. Yield it in
 * the Worker's Effect to export the class from the Worker's bundle. The
 * Effect runs once per isolate, beside the Worker's own; each call gets
 * its own request scope, and `Cloudflare.WorkerExecutionContext` holds the
 * call's `ctx.props`.
 *
 * **Example:** Declare the entrypoint and its implementation together
 * ```typescript
 * export class Gateway extends Cloudflare.WorkerEntrypoint<Gateway>()(
 *   "Gateway",
 *   Effect.gen(function* () {
 *     const ctx = yield* Cloudflare.WorkerExecutionContext;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { tenant } = yield* ctx.props;
 *         return HttpServerResponse.text(`tenant: ${String(tenant)}`);
 *       }),
 *       greet: (name: string) => Effect.succeed(`hello ${name}`),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Export it from the Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // exports `class Gateway extends WorkerEntrypoint` from the bundle
 *     yield* Gateway;
 *     return {
 *       fetch: Effect.succeed(HttpServerResponse.text("default")),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Providing an Entrypoint as a Layer
 * A Worker that binds an entrypoint imports its class. Declare the class
 * without an implementation and give the implementation to the host Worker
 * as a Layer, so only the host's bundle carries it. Declare the host Worker
 * the same way, and list the entrypoint under `entrypoints`: that exports it
 * from the Worker and lets another Worker bind it.
 *
 * **Example:** Declare the class
 * ```typescript
 * // gateway.ts
 * export class Gateway extends Cloudflare.WorkerEntrypoint<
 *   Gateway,
 *   { greet: (name: string) => Effect.Effect<string> }
 * >()("Gateway") {}
 * ```
 *
 * **Example:** Implement it and provide it to the host Worker
 * ```typescript
 * // api.ts
 * export const GatewayLive = Gateway.make(
 *   Effect.gen(function* () {
 *     const counters = yield* Counter;
 *     return {
 *       greet: (name: string) =>
 *         counters.getByName(name).increment().pipe(Effect.map((n) => `hello ${name} #${n}`)),
 *     };
 *   }),
 * );
 *
 * export class Api extends Cloudflare.Worker<Api>()("Api", {
 *   entrypoints: [Gateway],
 * }) {}
 *
 * export default Api.make(
 *   { main: import.meta.url },
 *   Effect.succeed({
 *     fetch: Effect.succeed(HttpServerResponse.text("default")),
 *   }).pipe(Effect.provide(GatewayLive)),
 * );
 * ```
 *
 * ### Calling an Entrypoint from an Effect Worker
 * `Gateway.from(worker)` binds the entrypoint of the Worker that exports it
 * and returns a client whose methods are Effects. It type-checks when the
 * Worker lists the entrypoint under `entrypoints`.
 * Inside the host Worker, `yield* Gateway` returns the same client over workerd's
 * `ctx.exports` loopback, which deploys no binding.
 *
 * **Example:** Bind another Worker's entrypoint
 * ```typescript
 * export default class Caller extends Cloudflare.Worker<Caller>()(
 *   "Caller",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const gateway = yield* Gateway.from(Api);
 *     return {
 *       fetch: gateway.greet("sam").pipe(Effect.map((text) => HttpServerResponse.text(text))),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Declaring an Entrypoint's Props
 * An entrypoint can declare the props its calls carry (`ctx.props`) with a
 * schema. Binding it then returns a function from the props to a client, so
 * each call carries its own, and the entrypoint reads them back decoded.
 *
 * **Example:** Declare the props
 * ```typescript
 * export class Gateway extends Cloudflare.WorkerEntrypoint<
 *   Gateway,
 *   { greet: (name: string) => Effect.Effect<string> }
 * >()("Gateway", {
 *   props: Schema.Struct({ tenant: Schema.String }),
 * }) {}
 * ```
 *
 * **Example:** Read them in the entrypoint
 * ```typescript
 * export const GatewayLive = Gateway.make(
 *   Effect.gen(function* () {
 *     const props = yield* Gateway.props;
 *     return {
 *       greet: (name: string) =>
 *         props.pipe(Effect.map(({ tenant }) => `hello ${name} from ${tenant}`)),
 *     };
 *   }),
 * );
 * ```
 *
 * **Example:** Pass them with a call
 * ```typescript
 * // Construction
 * const gateway = yield* Gateway.from(Api);
 *
 * // in a handler
 * yield* gateway({ tenant: "acme" }).greet("sam");
 * ```
 *
 * **Example:** Route a container's requests through an entrypoint
 * ```typescript
 * // in a Durable Object of the Worker that provides `GatewayLive`
 * const gateway = yield* Gateway;
 *
 * yield* sandbox.interceptOutboundHttps("api.example.com", gateway({ tenant }));
 * ```
 *
 * @resource
 * @product Workers
 * @category Workers & Compute
 */
export interface WorkerEntrypointFunction {
  /** A named entrypoint of an Effect Worker, implemented by a Layer (`.make`). */
  <Self, Shape>(): {
    <Name extends string>(name: Name): WorkerEntrypointClass<Self, Shape, Self, never>;
    <Name extends string, Props>(
      name: Name,
      options: WorkerEntrypointDeclaration<Props>,
    ): WorkerEntrypointClass<Self, Shape, Self, Props>;
  };
  /** A named entrypoint of an Effect Worker, declared with its implementation. */
  <Self>(): {
    <Shape extends WorkerShape, Req = never>(
      name: string,
      impl: Effect.Effect<Shape, ConfigError, Req>,
    ): Effect.Effect<Shape & FetcherSource, ConfigError, Worker | Req> &
      HostedExport & {
        new (_: never): Shape & WorkerEntrypointInstance;
        from: WorkerEntrypointFrom<Self, Shape, never>;
        props: WorkerEntrypointProps<never>;
      };
    <Props, Shape extends WorkerShape, Req = never>(
      name: string,
      options: WorkerEntrypointDeclaration<Props>,
      impl: Effect.Effect<Shape, ConfigError, Req>,
    ): Effect.Effect<WorkerEntrypointClient<Shape, Props>, ConfigError, Worker | Req> &
      HostedExport & {
        new (_: never): Shape & WorkerEntrypointInstance;
        from: WorkerEntrypointFrom<Self, Shape, Props>;
        props: WorkerEntrypointProps<Props>;
      };
  };
  /** A binding to an entrypoint of this Worker: the named class. */
  <Entrypoint extends Rpc.WorkerEntrypointBranded | undefined = undefined>(
    entrypointOrOptions: string | WorkerEntrypointOptions,
  ): WorkerEntrypointBinding<NoInfer<Entrypoint>>;
  /** A binding to an entrypoint of another Worker: its default export, or the named class. */
  <Entrypoint extends Rpc.WorkerEntrypointBranded | undefined = undefined>(
    worker: Worker,
    entrypointOrOptions?: string | WorkerEntrypointOptions,
  ): WorkerEntrypointBinding<NoInfer<Entrypoint>>;
}

/**
 * The class `Cloudflare.WorkerEntrypoint<Self, Shape>()(name)` returns. Yield
 * it in the host Worker to export the entrypoint; `make` builds the Layer
 * that implements it.
 */
export type WorkerEntrypointClass<Self, Shape, Req, Props> = Effect.Effect<
  WorkerEntrypointClient<Shape, Props>,
  never,
  Worker | Req
> &
  HostedExport & {
    new (_: never): Shape & WorkerEntrypointInstance;
    /** Bind this entrypoint of the Worker that exports it. */
    from: WorkerEntrypointFrom<Self, Shape, Props>;
    /** The props a call arrived with, yielded in the entrypoint's Construction. */
    props: WorkerEntrypointProps<Props>;
    /** The Layer implementing the entrypoint, provided to its host Worker. */
    make<ImplReq = never>(
      impl: Effect.Effect<WorkerEntrypointImpl<Shape>, ConfigError, ImplReq>,
    ): Layer.Layer<Self, ConfigError, Worker | ImplReq>;
  };

/**
 * What implements an entrypoint's `Shape`: each handler and method may also
 * use what every call runs with, which the caller's client never sees.
 */
export type WorkerEntrypointImpl<Shape> = {
  [K in keyof Shape]: Shape[K] extends (
    ...args: infer Args
  ) => Effect.Effect<infer A, infer E, infer R>
    ? (...args: Args) => Effect.Effect<A, E, R | RuntimeContext | Scope.Scope>
    : Shape[K] extends Effect.Effect<infer A, infer E, infer R>
      ? Effect.Effect<A, E, R | RuntimeContext | Scope.Scope>
      : Shape[K];
};

/**
 * Marks the instance type of an entrypoint class, so a Durable Object can
 * yield one and leave its Layer to the Worker that hosts both.
 */
export interface WorkerEntrypointInstance {
  /** @internal phantom */
  readonly "~alchemy/entrypoint": true;
}

/** What an entrypoint declares beside its name. */
export interface WorkerEntrypointDeclaration<Props> {
  /**
   * The props every call to the entrypoint carries (`ctx.props`). Callers
   * must pass them, and the entrypoint reads them back decoded with
   * `Gateway.props`.
   */
  props: Schema.Codec<Props, Record<string, unknown>, never, never>;
}

/**
 * What yielding an entrypoint in its host Worker returns: its client, or,
 * when it declares props, a function from the props to its client.
 */
export type WorkerEntrypointClient<Shape, Props> = [Props] extends [never]
  ? Shape & FetcherSource
  : (props: Props) => Shape & FetcherSource;

/**
 * `Gateway.props`: yielded in the entrypoint's Construction, an Effect of the
 * props the current call arrived with.
 */
export type WorkerEntrypointProps<Props> = Effect.Effect<
  Effect.Effect<[Props] extends [never] ? Record<string, unknown> : Props, never, RuntimeContext>
>;

/** `Gateway.from(worker)`: a client of the entrypoint `worker` exports. */
export type WorkerEntrypointFrom<Self, Shape, Props> = <Req = never>(
  worker: WorkerEntrypoints<Self> | Effect.Effect<WorkerEntrypoints<Self>, never, Req>,
) => Effect.Effect<WorkerEntrypointClient<Shape, Props>, never, Worker | Req>;

/** A call reached an entrypoint with props its declaration does not accept. */
export class WorkerEntrypointPropsError extends Data.TaggedError("WorkerEntrypointPropsError")<{
  entrypoint: string;
  message: string;
}> {}

export const isEntrypointExport = (value: unknown): value is EntrypointExport =>
  typeof value === "object" && (value as { kind?: unknown } | null)?.kind === "entrypoint";

/**
 * Export an entrypoint from the surrounding Worker and return a client of
 * it over workerd's `ctx.exports` loopback.
 */
const hostEntrypoint = Effect.fn(function* <Shape, Req>(
  name: string,
  impl: Effect.Effect<Shape, ConfigError, Req>,
  props: PropsSchema | undefined,
) {
  const worker = yield* Worker;
  const shape = yield* impl;
  // Handlers run with the services the Effect resolved, minus what the
  // bridge supplies per call (the same set a Worker's own listeners leave out).
  const services = (yield* Effect.context<never>()).pipe(
    Context.omit(
      ConfigProvider.ConfigProvider,
      EventLifetime,
      Layer.CurrentMemoMap,
      Logger.CurrentLoggers,
      RuntimeContext,
      Scope.Scope,
      Tracer.ParentSpan,
      Tracer.Tracer,
      WorkerExecutionContext,
    ),
  );
  yield* worker.export(name, {
    kind: "entrypoint",
    shape: (shape ?? {}) as Record<string, unknown>,
    services,
  } satisfies EntrypointExport);
  return makeBinding(name, loopbackOf(name), props);
});

/** workerd's `ctx.exports` loopback to one of this Worker's own entrypoints. */
const loopbackOf = (name: string) =>
  cloudflare_workers.pipe(Effect.map(({ exports }) => (exports as Record<string, unknown>)[name]));

/** An Effect of a native stub: the loopback, or a service binding read from `env`. */
type StubSource = Effect.Effect<unknown, never, WorkerEnvironment>;

/**
 * A typed client over a native stub. Its property names are the entrypoint's
 * methods, so the stub itself is carried under `FetcherSource`.
 */
const makeClient = (source: StubSource): object =>
  new Proxy(makeRpcStub<object>(source), {
    get: (target, prop, receiver) =>
      prop === FetcherSource ? source : Reflect.get(target, prop, receiver),
    has: (target, prop) => prop === FetcherSource || Reflect.has(target, prop),
  });

/**
 * What binding an entrypoint returns: its client, or, when it declares props,
 * a function from the props to a client that carries them. The loopback is
 * callable with `{ props }`; through a service binding each call is forwarded
 * with its props (`ENTRYPOINT_WITH_PROPS`).
 */
const makeBinding = (name: string, source: StubSource, props: PropsSchema | undefined): object =>
  props === undefined
    ? makeClient(source)
    : (value: unknown) =>
        makeClient(
          Effect.all([source, Schema.encodeUnknownEffect(props)(value)]).pipe(
            Effect.flatMap(([stub, encoded]) =>
              typeof stub === "function"
                ? Effect.sync(() =>
                    (stub as (options: { props: unknown }) => unknown)({ props: encoded }),
                  )
                : Effect.succeed(
                    new Proxy(
                      {},
                      {
                        get:
                          (_, method) =>
                          (...args: unknown[]) =>
                            (stub as Record<string, (...args: unknown[]) => Promise<unknown>>)[
                              ENTRYPOINT_WITH_PROPS
                            ](encoded, method, args),
                      },
                    ),
                  ),
            ),
            Effect.mapError(
              (error) =>
                new WorkerEntrypointPropsError({ entrypoint: name, message: String(error) }),
            ),
            Effect.orDie,
          ),
        );

type PropsSchema = Schema.Codec<unknown, Record<string, unknown>, never, never>;

/** `WorkerEntrypoint<Self>()`: the declaration of a named entrypoint. */
const declareEntrypoint = <Req>(
  name: string,
  optionsOrImpl?: { props?: PropsSchema } | Effect.Effect<object, ConfigError, Req>,
  implWithOptions?: Effect.Effect<object, ConfigError, Req>,
) => {
  const impl = Effect.isEffect(optionsOrImpl) ? optionsOrImpl : implWithOptions;
  const schema = Effect.isEffect(optionsOrImpl) ? undefined : optionsOrImpl?.props;
  const from = (worker: Worker) =>
    Effect.map(bindWorkerSource(worker, name), (source) => makeBinding(name, source, schema));
  // Yielded in Construction, where `WorkerExecutionContext` is the deferred
  // one: the Effect it returns reads the props of the call that runs it.
  const props = Effect.gen(function* () {
    const ctx = yield* WorkerExecutionContext;
    if (schema === undefined) return ctx.props;
    return ctx.props.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(
        (error) => new WorkerEntrypointPropsError({ entrypoint: name, message: String(error) }),
      ),
      Effect.orDie,
    );
  });
  if (impl !== undefined) {
    return class extends effectClass(hostEntrypoint(name, impl, schema)) {
      static readonly [HostedExport] = name;
      static from = from;
      static props = props;
    };
  }
  // Building the Layer `make` returns exports the entrypoint from the Worker
  // that provides it. Yielding the class needs that Layer only in its type:
  // the binding is the loopback, so a Durable Object can yield it and leave
  // the requirement to the Worker that provides the Layer.
  class Tag extends Context.Service<Tag, object>()(`Cloudflare.WorkerEntrypoint(${name})`) {}
  const binding = Effect.sync(() => makeBinding(name, loopbackOf(name), schema));
  // The Layer is required, not read.
  return class extends effectClass(binding as Effect.Effect<object, never, Tag>) {
    static readonly [HostedExport] = name;
    static from = from;
    static props = props;
    static make = <ImplReq>(impl: Effect.Effect<object, ConfigError, ImplReq>) =>
      Layer.effect(Tag, hostEntrypoint(name, impl, schema));
  };
};

export const WorkerEntrypoint: WorkerEntrypointFunction = ((
  ...args: [(Worker | string | WorkerEntrypointOptions)?, (string | WorkerEntrypointOptions)?]
) => {
  if (args.length === 0) return declareEntrypoint;
  const [workerOrEntrypoint, entrypointOrOptions] = args;
  // A Worker resource carries its `Type`; a bare name or options object
  // names an entrypoint of this Worker. A `Worker.ref(...)` is a callable
  // Output proxy (`typeof` is "function"), so match on `Type` rather than
  // on the value's shape.
  const targetsWorker = isResourceOfType(workerOrEntrypoint, WorkerTypeId);
  const worker = targetsWorker ? (workerOrEntrypoint as Worker) : undefined;
  const entrypoint = targetsWorker
    ? entrypointOrOptions
    : (workerOrEntrypoint as string | WorkerEntrypointOptions | undefined);
  const options = typeof entrypoint === "string" ? { entrypoint } : (entrypoint ?? {});
  return {
    kind: WorkerEntrypointTypeId,
    worker,
    entrypoint: options.entrypoint,
    props: options.props,
  };
}) as WorkerEntrypointFunction;

/** Structural guard for {@link WorkerEntrypointBinding} `env` values. */
export const isWorkerEntrypoint = (value: unknown): value is WorkerEntrypointBinding<any> =>
  typeof value === "object" &&
  value !== null &&
  (value as { kind?: unknown }).kind === WorkerEntrypointTypeId;
