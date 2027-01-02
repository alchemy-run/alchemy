import type { Dependencies } from "alchemy/Dependencies";
import type { HttpEffect } from "alchemy/Http";
import type { Input } from "alchemy/Input";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { effectClass, taggedFunction } from "alchemy/Util/effect";
import { HostedExport } from "alchemy/Workers/HostedExport";
import { wrapRpcDurableObjectImpl } from "alchemy/Workers/Workerd/RpcDurableObject";
import type { ConfigError } from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { HttpServerError } from "effect/http/HttpServerError";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import type { HttpServerResponse } from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import type { Rpc, RpcGroup } from "effect/rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import {
  DurableObject,
  type DurableObjectGetDurableObjectOptions,
  type DurableObjectLike,
  type DurableObjectProps,
  type DurableObject as DurableObjectType,
  type DurableObjectServices,
} from "./DurableObject.ts";
import { DurableObjectState } from "./DurableObjectState.ts";
import { bindEffectRpc } from "./Rpc.ts";
import type { Worker as WorkerService } from "./Worker.ts";

/**
 * Props of an `RpcDurableObject` declaration: the RPC
 * {@link RpcDurableObjectProps.schema} plus the same class props the class
 * and inline forms of {@link DurableObject} accept (`className`,
 * `renamedFrom`, `transferredFrom`, `errors`).
 *
 * Set {@link DurableObjectProps.transferredFrom} on the new host to move the
 * class, with its stored objects, from the Worker that hosted it before, and
 * {@link DurableObjectProps.renamedFrom} to take over a class this Worker
 * hosted under another name.
 */
export interface RpcDurableObjectProps<Rpcs extends Rpc.Any> extends Pick<
  DurableObjectProps,
  "className" | "renamedFrom" | "transferredFrom" | "errors"
> {
  /** The RPC schema shared by the Durable Object and its clients. */
  readonly schema: RpcGroup.RpcGroup<Rpcs>;
}

type HandlerImplementation<Rpcs extends Rpc.Any, Provided, InnerR, InitReq> = Effect.Effect<
  Effect.Effect<
    Layer.Layer<Rpc.ToHandler<Rpcs> | Provided, never, InnerR | RuntimeContext>,
    never,
    DurableObjectServices | RuntimeContext
  >,
  ConfigError,
  InitReq
>;

type HandlerRequirements<Rpcs extends Rpc.Any, Provided, InnerR, InitReq> =
  | WorkerService
  | Exclude<
      InitReq | InnerR | Exclude<Rpc.Middleware<Rpcs>, Provided> | Rpc.ServicesServer<Rpcs>,
      DurableObjectServices | RuntimeContext
    >;

/**
 * The runtime value bound to a typed rpc Durable Object namespace.
 * Same shape as the underlying {@link DurableObjectType} for
 * binding metadata (name, namespaceId, kind), but `getByName(id)`
 * returns a typed Effect `RpcClient` over the rpc server living on
 * the DO's `fetch` handler.
 */
export interface RpcDurableObject<Self, Rpcs extends Rpc.Any = Rpc.Any> extends Omit<
  DurableObjectType<{ fetch: HttpEffect<DurableObjectState> }>,
  "getByName" | "get" | "Shape"
> {
  /** @internal phantom — keeps `Self` reachable through the inferred type */
  Self?: Self;
  /**
   * Select a named instance and forward an HTTP request or WebSocket upgrade.
   * Every RPC on the upgraded socket targets that same instance.
   */
  readonly fetch: (
    id: string,
    request: HttpServerRequest,
    options?: DurableObjectGetDurableObjectOptions,
  ) => Effect.Effect<HttpServerResponse, HttpServerError>;
  readonly getByName: (
    id: string,
    options?: DurableObjectGetDurableObjectOptions,
  ) => Effect.Effect<
    RpcClient.RpcClient<Rpcs, RpcClientError.RpcClientError>,
    never,
    Rpc.MiddlewareClient<Rpcs>
  >;
}

// Context tag carrying the surrounding `RpcDurableObject`
// inside an rpc DO impl. Yield it from within a DO handler to refer
// back to the surrounding namespace (e.g. to fan a call out to
// sibling instances). Documented as part of the main
// `RpcDurableObject` JSDoc below.
export class RpcDurableObjectScope extends Context.Service<
  RpcDurableObjectScope,
  RpcDurableObject<unknown>
>()("Cloudflare.RpcDurableObject") {}

export interface RpcDurableObjectClass extends Effect.Effect<
  RpcDurableObject<unknown>,
  never,
  RpcDurableObjectScope
> {
  /**
   * Class-based forms: `class Counter extends RpcDurableObject<Counter>()(...)`.
   *
   * Modular (no impl):
   * ```ts
   * class Counter extends RpcDurableObject<Counter>()(
   *   "Counter",
   *   { schema: CounterRpcs },
   * ) {}
   * export const CounterLive = Counter.make(/* impl *\/);
   * ```
   * Inline impl:
   * ```ts
   * class Counter extends RpcDurableObject<Counter>()(
   *   "Counter",
   *   { schema: CounterRpcs },
   *   Effect.gen(function* () { ... }),
   * ) {}
   * ```
   */
  <Self>(): {
    /** Modular form: separate `static make(impl)` + `static from(scriptName | Worker)`. */
    <Rpcs extends Rpc.Any>(
      name: string,
      props: RpcDurableObjectProps<Rpcs>,
    ): Effect.Effect<RpcDurableObject<Self, Rpcs>, never, WorkerService | Self> &
      HostedExport & {
        new (_: never): {};
        from(
          scriptName: Input<string>,
        ): Effect.Effect<RpcDurableObject<Self, Rpcs>, never, WorkerService>;
        from<Req = never>(
          worker: Dependencies<Self> | Effect.Effect<Dependencies<Self>, ConfigError, Req>,
        ): Effect.Effect<RpcDurableObject<Self, Rpcs>, never, WorkerService | Req>;
        make<Provided = never, InnerR = never, InitReq = never>(
          impl: HandlerImplementation<Rpcs, Provided, InnerR, InitReq>,
        ): Layer.Layer<Self, never, HandlerRequirements<Rpcs, Provided, InnerR, InitReq>>;
        make<InnerR = never, InitReq = never>(
          impl: Effect.Effect<
            Effect.Effect<
              Effect.Effect<HttpEffect<InnerR>, never, InnerR | RuntimeContext>,
              never,
              DurableObjectServices | RuntimeContext
            >,
            ConfigError,
            InitReq
          >,
        ): Layer.Layer<
          Self,
          never,
          WorkerService | Exclude<InitReq | InnerR, DurableObjectServices>
        >;
      };
    /** Inline handler Layer; the runtime supplies the RPC transports. */
    <Rpcs extends Rpc.Any, Provided = never, InnerR = never, InitReq = never>(
      name: string,
      props: RpcDurableObjectProps<Rpcs>,
      impl: HandlerImplementation<Rpcs, Provided, InnerR, InitReq>,
    ): Effect.Effect<
      RpcDurableObject<Self, Rpcs>,
      never,
      HandlerRequirements<Rpcs, Provided, InnerR, InitReq>
    > &
      HostedExport & { new (_: never): {} };
    /** Inline-impl form. */
    <Rpcs extends Rpc.Any, InnerR = never, InitReq = never>(
      name: string,
      props: RpcDurableObjectProps<Rpcs>,
      impl: Effect.Effect<
        Effect.Effect<
          Effect.Effect<HttpEffect<InnerR>, never, InnerR | RuntimeContext>,
          never,
          DurableObjectServices | RuntimeContext
        >,
        ConfigError,
        InitReq
      >,
    ): Effect.Effect<
      RpcDurableObject<Self, Rpcs>,
      never,
      WorkerService | Exclude<InitReq | InnerR, DurableObjectServices>
    > & {
      new (_: never): {};
    };
  };
  /**
   * Descriptor-only form, for `worker.bind` declarations. Accepts the same
   * binding props as {@link DurableObject}, including `transferredFrom` and
   * `renamedFrom`, and forwards them to the descriptor unchanged.
   */
  <Rpcs extends Rpc.Any>(
    name: string,
    props: {
      readonly schema: RpcGroup.RpcGroup<Rpcs>;
    } & Partial<DurableObjectProps>,
  ): DurableObjectLike<{ fetch: HttpEffect<DurableObjectState> }>;
  /** Bare handler-Layer form. */
  <Rpcs extends Rpc.Any, Provided = never, InnerR = never, InitReq = never>(
    name: string,
    props: RpcDurableObjectProps<Rpcs>,
    impl: HandlerImplementation<Rpcs, Provided, InnerR, InitReq>,
  ): Effect.Effect<
    RpcDurableObject<unknown, Rpcs>,
    never,
    HandlerRequirements<Rpcs, Provided, InnerR, InitReq>
  >;
  /** Bare form: `(name, { schema }, impl)` */
  <Rpcs extends Rpc.Any, InnerR = never, InitReq = never>(
    name: string,
    props: RpcDurableObjectProps<Rpcs>,
    impl: Effect.Effect<
      Effect.Effect<Effect.Effect<HttpEffect<InnerR>, never, InnerR>, never, DurableObjectServices>,
      ConfigError,
      InitReq
    >,
  ): Effect.Effect<
    RpcDurableObject<unknown, Rpcs>,
    never,
    WorkerService | Exclude<InitReq | InnerR, DurableObjectServices>
  >;
}

/**
 * `RpcDurableObject` is sugar over {@link DurableObject}
 * for Durable Objects whose surface is a typed Effect `RpcGroup`. The
 * inner Effect returns the group's handler Layer, automatically enabling
 * HTTP RPC with NDJSON and hibernating WebSocket RPC with JSON. Incoming
 * requests select the transport. Consumers see `namespace.getByName(id)`
 * as a typed HTTP `RpcClient`.
 * Existing implementations returning `RpcServer.toHttpEffect(group)` remain
 * supported for HTTP.
 *
 * Use this over alchemy's built-in DO method bridge whenever values
 * crossing the DO boundary contain `Schema.Class` instances. The
 * built-in bridge `JSON.stringify`s every method return value, which
 * strips class identity (e.g. an `effect/ai` `Response.Usage` instance
 * becomes a plain struct on the consumer side). With
 * `RpcDurableObject`, both ends go through the same
 * `RpcSerialization` codec, so `Schema.decode` reconstructs class
 * instances correctly.
 *
 *
 * ### Defining the rpc group
 * **Example:** DO-scoped rpc schemas
 * The DO instance *is* the session, so the group payloads typically
 * don't include any per-session identifier — only the per-call inputs.
 * ```typescript
 * import * as Schema from "effect/Schema";
 * import { Rpc, RpcGroup } from "effect/rpc";
 *
 * const setTitle = Rpc.make("setTitle", {
 *   success: Schema.Void,
 *   payload: { title: Schema.String },
 * });
 *
 * const getTitle = Rpc.make("getTitle", {
 *   success: Schema.String,
 *   payload: {},
 * });
 *
 * export class CounterRpcs extends RpcGroup.make(setTitle, getTitle) {}
 * ```
 *
 * ### Implementing the Durable Object
 * **Example:** Class form (recommended)
 * Mirrors `Cloudflare.DurableObject<Self>()(...)` — same
 * outer/inner Effect pattern. The outer Effect resolves shared deps;
 * the per-instance inner Effect returns the RPC handler Layer.
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { CounterRpcs } from "./rpcs.ts";
 *
 * export default class Counter extends Cloudflare.RpcDurableObject<Counter>()(
 *   "Counter",
 *   { schema: CounterRpcs },
 *   Effect.gen(function* () {
 *     // outer init: shared deps + the instance state reference
 *     const state = yield* Cloudflare.DurableObjectState;
 *     return Effect.gen(function* () {
 *       // inner (runtime): state.storage is RuntimeContext-colored, so
 *       // the handler closures that call it live here
 *       return CounterRpcs.toLayer({
 *         setTitle: ({ title }) => state.storage.put("title", title),
 *         getTitle: () =>
 *           Effect.map(state.storage.get<string>("title"), (t) => t ?? ""),
 *       });
 *     });
 *   }),
 * ) {}
 * ```
 *
 * ### Calling the DO from a Worker
 * **Example:** Typed rpc client at the call site
 * `yield* Counter` resolves to a value whose `getByName(id)` returns
 * an `Effect<RpcClient<CounterRpcs>>`. Each rpc method is a typed
 * Effect/Stream factory — no `RpcClient.make` setup needed. Yield
 * the client inside a per-request `Effect.scoped` handler so it's
 * freed with the request.
 * ```typescript
 * import Counter from "./counter.ts";
 *
 * Effect.gen(function* () {
 *   const counters = yield* Counter;
 *   const client = yield* counters.getByName("global");
 *   yield* client.setTitle({ title: "Hello" });
 *   const title = yield* client.getTitle({});
 *   return title;
 * }).pipe(Effect.scoped);
 * ```
 *
 * ### WebSocket RPC
 * **Example:** Forward a browser connection from the Worker
 * Handler-Layer implementations accept WebSocket upgrades automatically;
 * ordinary HTTP RPC remains available on the same object.
 * ```typescript
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * const counters = yield* Counter;
 * return {
 *   fetch: Effect.gen(function* () {
 *     const request = yield* HttpServerRequest;
 *     const path = new URL(request.url, "https://worker").pathname;
 *     const name = /^\/counters\/([a-zA-Z0-9_-]+)$/.exec(path)?.[1];
 *     if (!name) return HttpServerResponse.empty({ status: 404 });
 *     return yield* counters.fetch(name, request);
 *   }),
 * };
 * ```
 * A client connecting to `wss://example.com/counters/alice` targets the
 * `"alice"` instance. Every RPC on that socket stays on that object; RPC
 * payloads do not need an object ID. Another name selects another object.
 * The Worker defines this URL mapping, not Alchemy.
 * Authenticate and authorize access to the selected name before forwarding.
 * See the [Effect RPC guide](/cloudflare/apis/effect-rpc#connect-over-a-websocket)
 * for a browser client whose Layer owns the connection lifetime. Clients use
 * Effect's `RpcClient.layerProtocolSocket` with JSON serialization. Idle
 * connections survive hibernation. Restored sockets with unfinished requests
 * close with code `1012`; platform resets can also cause transport errors.
 * Requests and streams are never replayed. No application acknowledgment
 * methods or checkpoints are required.
 *
 * ### Modular form: separate the class from its runtime
 * **Example:** Class declaration with no impl + `static make(impl)`
 * The inline class form above bundles the runtime into the class
 * declaration. The two-arg form `(name, { schema })` declares the
 * class as a pure tagged identifier; provide the runtime separately
 * via `Class.make(impl)`. Consumer Workers can import the class for
 * binding (`Counter.from(HostWorker)`) without pulling the runtime
 * into their bundle.
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { CounterRpcs } from "./rpcs.ts";
 *
 * export class Counter extends Cloudflare.RpcDurableObject<Counter>()(
 *   "Counter",
 *   { schema: CounterRpcs },
 * ) {}
 *
 * // Only the host script imports this default export.
 * export default Counter.make(
 *   Effect.gen(function* () {
 *     const state = yield* Cloudflare.DurableObjectState;
 *     return Effect.gen(function* () {
 *       return CounterRpcs.toLayer({
 *         setTitle: ({ title }) => state.storage.put("title", title),
 *         getTitle: () =>
 *           Effect.map(state.storage.get<string>("title"), (t) => t ?? ""),
 *       });
 *     });
 *   }),
 * );
 * ```
 *
 * ### Cross-script binding via `Counter.from(Worker)`
 * **Example:** Hosting on WorkerA, binding from WorkerB
 * The host Worker lists `Counter` under `objects` (beside the id of a
 * `Worker`, or in the props of an `RpcWorker`) and provides `CounterLive`. Any other
 * Worker uses `Counter.from(HostWorker)` to bind to the same DO
 * instances — writes through `HostWorker.getByName(name)` are
 * visible from `Counter.from(HostWorker).getByName(name)`.
 * ```typescript
 * // host worker (declares + provides Counter)
 * import CounterLive, { Counter } from "./counter.ts";
 *
 * export class WorkerA extends Cloudflare.Worker<WorkerA>()("WorkerA", {
 *   objects: [Counter],
 * }) {}
 *
 * export default WorkerA.make(
 *   Effect.gen(function* () {
 *     const counters = yield* Counter; // local host binding
 *     // ... fetch handler ...
 *   }).pipe(Effect.provide(CounterLive)),
 * );
 *
 * // consumer worker (binds via .from)
 * export default class WorkerB extends Cloudflare.Worker<WorkerB>()(
 *   "WorkerB",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const counters = yield* Counter.from(WorkerA);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const client = yield* counters.getByName("shared");
 *         yield* client.setTitle({ title: "via WorkerB" });
 *         return HttpServerResponse.text("ok");
 *       }).pipe(Effect.scoped),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Self-hosted isolated namespace
 * A Worker that lists `Counter` under its own `objects` and provides
 * `CounterLive` hosts its own isolated namespace — instances under
 * it are separate from any other host's. Use `Counter.from(Self)`
 * inside the host to be explicit about which script's namespace
 * you're binding to.
 * ```typescript
 * export class WorkerC extends Cloudflare.Worker<WorkerC>()("WorkerC", {
 *   objects: [Counter],
 * }) {}
 *
 * export default WorkerC.make(
 *   Effect.gen(function* () {
 *     const counters = yield* Counter.from(WorkerC); // explicit self
 *     // ... fetch handler ...
 *   }).pipe(Effect.provide(CounterLive)),
 * );
 * ```
 *
 * ### Yielding the surrounding namespace from inside a DO
 * **Example:** `yield* RpcDurableObject` inside the DO impl
 * Lets a DO instance refer to its own namespace — e.g. to fan a call
 * out to sibling instances. Mirrors `yield* DurableObject`
 * on the regular `DurableObject`.
 * ```typescript
 * Effect.gen(function* () {
 *   const self = yield* Cloudflare.RpcDurableObject;
 *   const peer = yield* self.getByName("peer-1");
 *   yield* peer.setTitle({ title: "Sibling call" });
 * }).pipe(Effect.scoped);
 * ```
 *
 * ### Moving or renaming the class
 * An `RpcDurableObject` takes the same class props as {@link DurableObject}:
 * declare `transferredFrom` on the Worker that now hosts the class to move
 * it, with its stored objects, from its former host, and `renamedFrom` to
 * take over a class this Worker hosted under another name. See
 * {@link DurableObjectProps.transferredFrom} and
 * {@link DurableObjectProps.renamedFrom}.
 *
 * @resource
 * @product Workers
 * @category Workers & Compute
 */
export const RpcDurableObject: RpcDurableObjectClass = taggedFunction(
  RpcDurableObjectScope,
  (...args: any[]) => {
    // Class-form: zero args returns the inner builder. Inner-arg arity
    // distinguishes modular (`(name, { schema })`, no impl — `static
    // from`/`static make` provide the runtime) from inline-impl
    // (`(name, { schema }, impl)`).
    if (args.length === 0) {
      return (...inner: any[]) => {
        if (inner.length === 2) {
          const [name, props] = inner as [string, RpcDurableObjectProps<any>];
          return buildModular(name, props);
        }
        const [name, props, impl] = inner as [
          string,
          RpcDurableObjectProps<any>,
          Effect.Effect<Effect.Effect<any>>,
        ];
        return build(name, props, impl);
      };
    }
    // Descriptor-only form: `(name, { schema })` — no impl.
    if (args.length === 2) {
      const [name, props] = args as [
        string,
        {
          readonly schema: RpcGroup.RpcGroup<any>;
        } & Partial<DurableObjectProps>,
      ];
      // Delegate to the plain descriptor so every binding prop
      // (`className`, `scriptName`, `transferredFrom`, `renamedFrom`,
      // `storage`, `containers`) is kept exactly as `DurableObject` keeps it.
      return (DurableObject as any)(name, durableObjectProps(props));
    }
    // Bare form: `(name, { schema }, impl)`.
    const [name, props, impl] = args as [
      string,
      RpcDurableObjectProps<any>,
      Effect.Effect<Effect.Effect<any>>,
    ];
    return build(name, props, impl);
  },
) as any;

// The `DurableObject` props carried by an `RpcDurableObject` declaration:
// everything but the RPC `schema`, or `undefined` when there are none.
const durableObjectProps = (
  props: (Partial<DurableObjectProps> & { readonly schema?: unknown }) | undefined,
): Partial<DurableObjectProps> | undefined => {
  if (props === undefined) return undefined;
  const { schema: _schema, ...rest } = props;
  return Object.keys(rest).length === 0 ? undefined : rest;
};

// Wrap a raw `DurableObject` so its `getByName` returns a typed
// Effect `RpcClient` (via `bindEffectRpc`) instead of the built-in
// method-bridge stub. Used in every branch that produces a yieldable
// `RpcDurableObject` value.
const rpcWrap = (
  rawNs: DurableObjectType<any>,
  schema: RpcGroup.RpcGroup<any>,
): RpcDurableObject<any> => {
  const rpcView = bindEffectRpc(rawNs as any, schema);
  return Object.assign({}, rawNs, {
    getByName: rpcView.getByName,
    fetch: (
      id: string,
      request: HttpServerRequest,
      options?: DurableObjectGetDurableObjectOptions,
    ) => rawNs.getByName(id, options).fetch(request),
  }) as unknown as RpcDurableObject<any>;
};

const wrapImpl = (impl: Effect.Effect<Effect.Effect<any>>, props: RpcDurableObjectProps<any>) =>
  wrapRpcDurableObjectImpl(DurableObjectState, impl, props.schema);

const build = (
  name: string,
  props: RpcDurableObjectProps<any>,
  impl: Effect.Effect<Effect.Effect<any>>,
) => {
  // Inline-impl class form: delegate to `DurableObject`'s
  // inline class form, then expose the rpc-wrapped view at yield
  // time. No `static from`/`static make` because the impl is provided
  // eagerly here (consumers wanting cross-script binding use the
  // modular form below).
  // Called directly (not through the `DurableObject<Self>()` builder, which
  // only forwards `(name, propsOrImpl)`) so the props reach the inline form
  // `DurableObject(name, props, impl)`, shared by the inline class form and
  // the bare form.
  const underlying = (DurableObject as any)(name, durableObjectProps(props), wrapImpl(impl, props));
  // `underlying` is itself an Effect now, no `.asEffect()` hop required.
  const underlyingEff = underlying as Effect.Effect<DurableObjectType<any>, never, any>;
  const rpcBound = underlyingEff.pipe(
    Effect.map((rawNs) => rpcWrap(rawNs, props.schema)),
  ) as unknown as Effect.Effect<RpcDurableObject<any>>;
  return class extends effectClass(rpcBound) {
    static readonly [HostedExport] = underlying[HostedExport] as string;
  };
};

const buildModular = (name: string, props: RpcDurableObjectProps<any>) => {
  const { schema } = props;
  // Delegate to `DurableObject<Self>()(name)` (no-impl class
  // form) so we inherit its Self-tag plumbing for free:
  //   - yielding the class resolves to the live namespace via the tag
  //     (populated by `static make(impl)`'s Layer)
  //   - `static from(scriptName | Worker)` registers a foreign-script
  //     binding on the surrounding worker and yields a fresh handle
  // We just rpc-wrap each output so consumers see a typed `getByName`.
  const Underlying: any = (DurableObject as any)()(name, durableObjectProps(props));
  // `Underlying` is itself an Effect now, no `.asEffect()` hop required.
  const underlyingEff = Underlying as Effect.Effect<DurableObjectType<any>, never, any>;

  return class extends effectClass(
    underlyingEff.pipe(Effect.map((rawNs) => rpcWrap(rawNs, schema))) as unknown as Effect.Effect<
      RpcDurableObject<any>
    >,
  ) {
    static readonly [HostedExport] = Underlying[HostedExport] as string;
    static make = (impl: Effect.Effect<Effect.Effect<any>>) =>
      Underlying.make(wrapImpl(impl, props));

    static from = (
      worker: string | object | Effect.Effect<any, any, any>,
    ): Effect.Effect<RpcDurableObject<any>, any, any> =>
      Underlying.from(worker).pipe(
        Effect.map((rawNs: DurableObjectType<any>) => rpcWrap(rawNs, schema)),
      );
  };
};
