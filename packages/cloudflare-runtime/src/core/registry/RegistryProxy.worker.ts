/**
 * This file contains the worker entrypoints for the registry proxy.
 * The actual entrypoint is built dynamically in RegistryProxy.buildWorkerModules
 * so that we can bake in the initial registry state and export one
 * makeExternalDurableObject() per Durable Object class.
 */
import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import {
  HEADER_REGISTRY_UPDATE_SECRET,
  resolvedTargetKey,
  type ResolvedTarget,
  type ResolvedTargetMap,
  type StorageTarget,
  type Subscriber,
} from "./RegistryTypes.shared.ts";

interface Env {
  REGISTRY_DEBUG_PORT: Env.WorkerdDebugPortConnector;
  /** Per-instance credential required on registry pushes. */
  REGISTRY_UPDATE_SECRET: ArrayBuffer;
  /** This runtime's id as a storage owner candidate. */
  REGISTRY_OWNER_ID: string;
  /** One `StorageConnection` per storage directory. */
  STORAGE_CONNECTION: DurableObjectNamespace<StorageConnection>;
}

// -----------------------------------------------------------------------------
// Tail event serialization (`@cloudflare/workers-utils/tail-events`)
// -----------------------------------------------------------------------------

const SERIALIZED_DATE = "___serialized_date___";
const SERIALIZED_BIGINT = "___serialized_bigint___";

// A payload key that looks like one of the tags (optionally already escaped
// with leading "~") gets one more "~" on the way out and loses one on the way
// back, so a tag key that reaches the reviver unescaped is always one we wrote.
const RESERVED_KEY = /^~*___serialized_(?:date|bigint)___$/;
const ESCAPED_KEY = /^~+___serialized_(?:date|bigint)___$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * JSON replacer that serializes `Date` and `bigint` values into tagged
 * objects so they survive a JSON round-trip in tail event forwarding. A
 * `function` (not an arrow) so it can read the holder through `this`.
 */
function tailEventsReplacer(this: unknown, key: string, value: unknown): unknown {
  // `JSON.stringify()` calls `Date.prototype.toJSON()` before handing a value
  // to the replacer, so a real `Date` arrives here already flattened to an ISO
  // string. Read the untouched value back off the holder to catch those.
  if (typeof value === "string") {
    const original = (this as Record<string, unknown>)[key];
    return original instanceof Date ? { [SERIALIZED_DATE]: original.toISOString() } : value;
  }
  // Values a custom `toJSON()` returns reach the replacer unconverted.
  if (value instanceof Date) {
    return { [SERIALIZED_DATE]: value.toISOString() };
  }
  if (typeof value === "bigint") {
    return { [SERIALIZED_BIGINT]: value.toString() };
  }
  if (!isPlainRecord(value)) return value;
  if (!Object.keys(value).some((k) => RESERVED_KEY.test(k))) return value;
  const escaped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    escaped[RESERVED_KEY.test(k) ? `~${k}` : k] = v;
  }
  return escaped;
}

/**
 * JSON reviver that restores `Date` and `bigint` values from the tagged
 * objects produced by {@link tailEventsReplacer}.
 */
function tailEventsReviver(_key: string, value: unknown): unknown {
  if (!isPlainRecord(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const tagged = value[keys[0]!];
    if (keys[0] === SERIALIZED_DATE && typeof tagged === "string") {
      return new Date(tagged);
    }
    if (keys[0] === SERIALIZED_BIGINT && typeof tagged === "string") {
      try {
        return BigInt(tagged);
      } catch {
        return value;
      }
    }
  }
  if (!keys.some((k) => ESCAPED_KEY.test(k))) return value;
  const unescaped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    unescaped[ESCAPED_KEY.test(k) ? k.slice(1) : k] = v;
  }
  return unescaped;
}

/**
 * Receives registry pushes from the owning process (Miniflare's
 * `dev-registry-proxy.worker.ts` default export). The credential is verified
 * before the body is parsed; updates are only accepted on the loopback host's
 * root path and never from a browser (`Origin`).
 */
export default {
  async fetch(request, env) {
    const supplied = new TextEncoder().encode(
      request.headers.get(HEADER_REGISTRY_UPDATE_SECRET) ?? "",
    );
    const expected = env.REGISTRY_UPDATE_SECRET;
    if (
      expected === undefined ||
      supplied.byteLength !== expected.byteLength ||
      !crypto.subtle.timingSafeEqual(supplied, expected)
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    const url = new URL(request.url);
    if (
      url.pathname !== "/" ||
      url.hostname !== "127.0.0.1" ||
      !/^127\.0\.0\.1(?::\d+)?$/.test(request.headers.get("Host") ?? "") ||
      request.headers.has("Origin")
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    if (request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }
    Target.set(await request.json<ResolvedTargetMap>());
    return new Response("ok");
  },
} satisfies ExportedHandler<Env>;

declare namespace Env {
  /**
   * Represents the workerd debug port's ability to open connections to other
   * workerd instances by address. Mirrors the Cap'n Proto RPC interface exposed
   * by the workerd debug port.
   *
   * @see https://github.com/cloudflare/workerd/blob/main/src/workerd/server/server.c++
   */
  interface WorkerdDebugPortConnector {
    connect(address: string): WorkerdDebugPortClient;
    /**
     * This workerd process's own debug port, without a TCP connection back
     * to ourselves (workerd#7005). Absent on older workerd builds.
     */
    current?(): WorkerdDebugPortClient;
  }

  /**
   * A connected debug port client that can resolve service entrypoints and
   * Durable Object actors on a remote workerd instance.
   */
  interface WorkerdDebugPortClient {
    getEntrypoint(service: string, entrypoint?: string, props?: Record<string, unknown>): Fetcher;
    getActor(service: string, entrypoint: string, actorId: string): Fetcher;
  }
}

/**
 * The target map is a map of subscriber keys to resolved targets.
 * It is stored at the top level so it can be accessed synchronously
 * across all the worker entrypoints.
 */
export namespace Target {
  let value: ResolvedTargetMap = {};

  export function set(newValue: ResolvedTargetMap): void {
    value = newValue;
  }

  export interface Resolver<A = Fetcher> {
    resolve(): A | undefined;
  }

  /**
   * Constructs a cached target resolver for a subscriber.
   * This reuses the same fetcher while the target's debug port address and workerd instance are unchanged.
   * The `toFetcher` function should use the debug port binding to create a fetcher for the target service.
   */
  export function makeResolver<T extends Subscriber, A = Fetcher>(
    subscriber: T,
    toFetcher: (target: ResolvedTarget<T>) => A,
  ): Resolver<A> {
    const key = resolvedTargetKey(subscriber);
    let fetcher: A | undefined;
    let debugPortAddress: string | undefined;
    let instanceId: string | undefined;
    return {
      resolve: () => {
        const target = value[key] as ResolvedTarget<T> | undefined;
        if (!target) {
          fetcher = undefined;
          debugPortAddress = undefined;
          instanceId = undefined;
          return undefined;
        }
        if (
          fetcher &&
          debugPortAddress === target.debugPortAddress &&
          instanceId === target.instanceId
        ) {
          return fetcher;
        }
        fetcher = toFetcher(target);
        debugPortAddress = target.debugPortAddress;
        instanceId = target.instanceId;
        return fetcher;
      },
    };
  }
}

const HANDLER_RESERVED_KEYS = new Set<string>([
  "alarm",
  "connect",
  "self",
  "tail",
  "tailStream",
  "test",
  "trace",
  "webSocketClose",
  "webSocketError",
  "webSocketMessage",
]);

/**
 * Creates a Durable Object subclass that proxies all method calls and fetch requests
 * to a Durable Object running in a separate workerd instance.
 * This is a factory function because we need a separate one for each Durable Object class.
 */
export function makeExternalDurableObject(
  subscriber: Subscriber.DurableObject,
): typeof DurableObject<Env> {
  return class extends DurableObject<Env> {
    private resolver: Target.Resolver;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);

      this.resolver = Target.makeResolver(subscriber, (service) =>
        env.REGISTRY_DEBUG_PORT.connect(service.debugPortAddress).getActor(
          service.service,
          subscriber.className,
          this.ctx.id.toString(),
        ),
      );

      return new Proxy(this, {
        get: (_, prop) => {
          if (Reflect.has(this, prop)) {
            return Reflect.get(this, prop);
          }
          const fetcher = this.resolver.resolve();
          // Return a function-that-throws rather than throwing immediately:
          // workerd probes DO properties (fetch, alarm, etc.) via the get
          // trap, and throwing here would crash those internal checks.
          if (!fetcher) {
            return () => {
              throw new Error(this.notFoundMessage());
            };
          }
          return Reflect.get(fetcher, prop);
        },
      });
    }

    fetch(request: Request): Response | Promise<Response> {
      const fetcher = this.resolver.resolve();
      if (!fetcher) {
        return new Response(this.notFoundMessage(), { status: 503 });
      }
      return fetcher.fetch(request);
    }

    private notFoundMessage() {
      return `Durable Object "${subscriber.className}" defined in worker "${subscriber.scriptName}" not found. Make sure the worker is running locally and exports the class.`;
    }
  };
}

/**
 * Forwards queue consumer requests to the queue broker in the consuming worker.
 */
export class ExternalQueueConsumer extends WorkerEntrypoint<Env, Subscriber.QueueConsumer> {
  private target = Target.makeResolver(this.ctx.props, (service) =>
    this.env.REGISTRY_DEBUG_PORT.connect(service.debugPortAddress).getEntrypoint(service.service),
  );

  async fetch(request: Request): Promise<Response> {
    const fetcher = this.target.resolve();
    if (!fetcher) {
      console.warn(
        `[registry] No consumer registered for queue "${this.ctx.props.queueName}". Accepting and dropping message.`,
      );
      // Drain the request body before responding: workerd's queue client
      // does not settle the producer's `send()` promise until the request
      // body has been consumed, so responding without reading it would
      // leave `send()` pending forever.
      await request.arrayBuffer();
      return Response.json({
        metadata: {
          metrics: {
            backlogCount: 0,
            backlogBytes: 0,
            oldestMessageTimestamp: 0,
          },
        },
      });
    }
    return fetcher.fetch(request);
  }
}

export class ExternalService extends WorkerEntrypoint<Env, Subscriber.Worker> {
  // This is used to route fetch requests via the full middleware chain,
  // while RPC requests hit the user worker directly.
  private fetchTarget: Target.Resolver;
  private rpcTarget: Target.Resolver;

  constructor(ctx: ExecutionContext<Subscriber.Worker>, env: Env) {
    super(ctx, env);

    this.fetchTarget = Target.makeResolver(ctx.props, (service) =>
      env.REGISTRY_DEBUG_PORT.connect(service.debugPortAddress).getEntrypoint(
        service.fetchService,
        ctx.props?.entrypoint,
        ctx.props?.props,
      ),
    );
    this.rpcTarget = Target.makeResolver(ctx.props, (service) =>
      env.REGISTRY_DEBUG_PORT.connect(service.debugPortAddress).getEntrypoint(
        service.rpcService,
        ctx.props?.entrypoint,
        ctx.props?.props,
      ),
    );

    return new Proxy(this, {
      get: (_, prop) => {
        if (Reflect.has(this, prop)) {
          return Reflect.get(this, prop);
        }
        if (typeof prop === "string" && HANDLER_RESERVED_KEYS.has(prop)) {
          return undefined;
        }
        const fetcher = this.rpcTarget.resolve();
        if (!fetcher) {
          throw new Error(this.notFoundMessage());
        }
        return Reflect.get(fetcher, prop);
      },
    });
  }

  fetch(request: Request): Promise<Response> | Response {
    const fetcher = this.fetchTarget.resolve();
    if (!fetcher) {
      return new Response(this.notFoundMessage(), { status: 503 });
    }
    return fetcher.fetch(request);
  }

  /**
   * Forwards an inbound TCP connection to the remote worker's `connect()`
   * handler: opens a socket to the same address over the debug port and
   * pipes bytes both ways until either side closes.
   */
  async connect(socket: Socket): Promise<void> {
    const fetcher = this.rpcTarget.resolve();
    if (!fetcher) {
      await socket.close();
      throw new Error(this.notFoundMessage());
    }
    const { localAddress } = await socket.opened;
    const upstream = fetcher.connect(localAddress ?? "localhost:0", { allowHalfOpen: true });
    try {
      await upstream.opened;
      await Promise.all([
        socket.readable.pipeTo(upstream.writable),
        upstream.readable.pipeTo(socket.writable),
      ]);
    } finally {
      await Promise.allSettled([socket.close(), upstream.close()]);
    }
  }

  // Separate connection for scheduled: the debug port's EventDispatcher
  // doesn't support runScheduled/runAlarm/queue, so we forward via HTTP.
  async scheduled(controller: ScheduledController) {
    const fetcher = this.fetchTarget.resolve();
    if (!fetcher) {
      throw new Error(this.notFoundMessage());
    }
    const params = new URLSearchParams();
    if (controller.cron) {
      params.set("cron", controller.cron);
    }
    if (controller.scheduledTime) {
      params.set("time", String(controller.scheduledTime));
    }
    const response = await fetcher.fetch(
      `http://localhost/cdn-cgi/handler/scheduled?${params.toString()}`,
    );
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Scheduled handler returned HTTP ${response.status}: ${body}`);
    }
  }

  async tail(events: Array<TraceItem>) {
    const fetcher = this.fetchTarget.resolve();
    if (!fetcher) {
      console.warn(
        `[registry] Failed to forward tail events to "${this.ctx.props.scriptName}": worker not found`,
      );
      return;
    }
    // Filter out tail events to prevent infinite recursion (the remote tail() call would itself produce a tail event).
    const filtered = events.filter(
      (item) => !(item.event && "rpcMethod" in item.event && item.event.rpcMethod === "tail"),
    );
    const serializedEvents = JSON.parse(
      JSON.stringify(filtered, tailEventsReplacer),
      tailEventsReviver,
    );
    // @ts-expect-error tail() is not in the `Fetcher` type but it's a valid RPC call
    return await fetcher.tail(serializedEvents);
  }

  /**
   * Forwards a streaming tail session to the remote worker via RPC.
   *
   * workerd invokes `tailStream()` with the invocation's `onset` event and
   * expects back a handler that receives every subsequent event of the
   * session. We call the remote worker's `tailStream()` over the debug port;
   * the handler it returns comes back as an RPC stub (a callable function
   * stub, or an object whose per-event-type members are stubs), which stays
   * alive for the duration of this invocation — exactly the lifetime of the
   * streaming session. Each event is round-tripped through JSON (preserving
   * Dates/BigInts) because `TailEvent`s are host objects that cannot be
   * serialized over RPC directly.
   *
   * Unlike `tail()` above there is no recursion filter: a streaming `onset`
   * for a JS RPC invocation carries no method name (`info` is just
   * `{ type: "jsrpc" }`), so the remote `tailStream()` call cannot be told
   * apart from any other RPC invocation. Mutually-tailing workers should use
   * plain `tails` if they need the recursion guard.
   */
  async tailStream(
    event: TailStream.TailEvent<TailStream.Onset>,
  ): Promise<TailStream.TailEventHandler> {
    // workerd requires a handler back (returning nothing is a config error on
    // the consumer), so drop the rest of the session with a no-op when the
    // remote worker is missing or declines the session.
    const drop: TailStream.TailEventHandler = () => {};
    const fetcher = this.fetchTarget.resolve();
    if (!fetcher) {
      console.warn(
        `[registry] Failed to forward streaming tail session to "${this.ctx.props.scriptName}": worker not found`,
      );
      return drop;
    }
    const serialize = (tailEvent: unknown) =>
      JSON.parse(JSON.stringify(tailEvent, tailEventsReplacer), tailEventsReviver);
    const remote: TailStream.TailEventHandlerType | undefined =
      // @ts-expect-error tailStream() is not in the `Fetcher` type but it's a valid RPC call
      await fetcher.tailStream(serialize(event));
    if (!remote) {
      return drop;
    }
    return async (tailEvent) => {
      const serialized = serialize(tailEvent);
      if (typeof remote === "function") {
        return remote(serialized);
      }
      const handler = (remote as Record<string, unknown>)[tailEvent.event.type];
      if (typeof handler === "function") {
        return handler(serialized);
      }
    };
  }

  private notFoundMessage() {
    return `Worker "${this.ctx.props.scriptName}" not found. Make sure the worker is running locally.`;
  }
}

/**
 * Forwards a workflow binding to the workflow engine in the owner worker.
 */
export class ExternalWorkflow extends WorkerEntrypoint<Env, Subscriber.Workflow> {
  private target: Target.Resolver;

  constructor(ctx: ExecutionContext<Subscriber.Workflow>, env: Env) {
    super(ctx, env);
    this.target = Target.makeResolver(ctx.props, (service) =>
      env.REGISTRY_DEBUG_PORT.connect(service.debugPortAddress).getEntrypoint(
        service.service,
        "WorkflowBinding",
      ),
    );

    return new Proxy(this, {
      get: (_, prop) => {
        if (Reflect.has(this, prop)) {
          return Reflect.get(this, prop);
        }
        if (typeof prop === "string" && HANDLER_RESERVED_KEYS.has(prop)) {
          return undefined;
        }
        const fetcher = this.target.resolve();
        if (!fetcher) {
          throw new Error(this.notFoundMessage());
        }
        return Reflect.get(fetcher, prop);
      },
    });
  }

  async fetch(request: Request): Promise<Response> {
    const fetcher = this.target.resolve();
    if (!fetcher) {
      return new Response(this.notFoundMessage(), { status: 503 });
    }
    return fetcher.fetch(request);
  }

  private notFoundMessage() {
    return `Workflow "${this.ctx.props.workflowName}" defined in worker "${this.ctx.props.scriptName}" not found. Make sure the worker is running locally and exports the workflow.`;
  }
}

/**
 * A local RPC target whose members resolve lazily on another target. Used
 * for RPC properties that return RPC targets (e.g. Stream's `videos`): a
 * debug-port RPC property cannot itself cross this outer property path, so
 * the outer hop ends here and its methods are forwarded (Miniflare's
 * `ExternalRpcTarget`).
 */
class ExternalRpcTarget extends RpcTarget {
  constructor(resolve: () => object) {
    super();
    return new Proxy(this, {
      get(target, prop) {
        if (Reflect.has(target, prop)) {
          return Reflect.get(target, prop);
        }
        return Reflect.get(resolve(), prop);
      },
    });
  }
}

const HEADER_STORAGE_TARGET = "Alchemy-Storage-Target";

const notOwnedMessage = (scope: string) =>
  `No runtime owns the local storage at "${scope}". The runtime that owned it stopped; another will take over within a few seconds.`;

/**
 * Holds this runtime's connection to the owner of one storage directory.
 *
 * workerd pins a debug-port connection to the request that opened it, so an
 * entrypoint reaching the owner directly opens a TCP connection per call
 * (Miniflare's `ExternalServiceProxy` does). A burst of a few hundred calls
 * overflows the owner's accept queue (`SOMAXCONN`, 128 on macOS) and the
 * kernel resets them: "Network connection lost." A Durable Object keeps one
 * I/O context across its requests, so its connection is shared by every call,
 * multiplexed over Cap'n Proto RPC.
 */
export class StorageConnection extends DurableObject<Env> {
  private owner: Target.Resolver<Env.WorkerdDebugPortClient> | undefined;

  // A `Request` passed as an RPC argument arrives with a body even for GET,
  // so the target rides in a header to the native fetch handler instead.
  override fetch(request: Request): Promise<Response> {
    const target = JSON.parse(request.headers.get(HEADER_STORAGE_TARGET)!) as StorageTarget;
    const headers = new Headers(request.headers);
    headers.delete(HEADER_STORAGE_TARGET);
    if (!this.entrypoint(target)) {
      return Promise.resolve(new Response(notOwnedMessage(target.scope), { status: 503 }));
    }
    return this.use(target, (fetcher) => fetcher.fetch(new Request(request, { headers })));
  }

  call(target: StorageTarget, method: string, args: unknown[]): Promise<unknown> {
    return this.use(target, (fetcher) =>
      (Reflect.get(fetcher, method) as (...args: unknown[]) => unknown)(...args),
    );
  }

  property(target: StorageTarget, name: string): unknown {
    return Reflect.get(this.ownerEntrypoint(target), name);
  }

  private async use<A>(target: StorageTarget, f: (fetcher: Fetcher) => A): Promise<Awaited<A>> {
    try {
      return await f(this.ownerEntrypoint(target));
    } catch (error) {
      // Reconnect on the next call if the owner dropped the connection.
      if (error instanceof Error && error.message.startsWith("Network connection lost")) {
        this.owner = undefined;
      }
      throw error;
    }
  }

  private ownerEntrypoint(target: StorageTarget): Fetcher {
    const fetcher = this.entrypoint(target);
    if (!fetcher) throw new Error(notOwnedMessage(target.scope));
    return fetcher;
  }

  private entrypoint({ scope, service, entrypoint, props }: StorageTarget): Fetcher | undefined {
    this.owner ??= Target.makeResolver({ kind: "storage-owner", scope }, (owner) => {
      const debugPort = this.env.REGISTRY_DEBUG_PORT;
      return owner.ownerId === this.env.REGISTRY_OWNER_ID && typeof debugPort.current === "function"
        ? debugPort.current()
        : debugPort.connect(owner.debugPortAddress);
    });
    return this.owner.resolve()?.getEntrypoint(service, entrypoint, props);
  }
}

/**
 * Forwards a storage simulator binding (D1, R2, KV, ...) to the runtime that
 * owns the storage directory, so only one workerd process opens its SQLite
 * files (Miniflare's shared storage `ExternalServiceProxy` with
 * `storage: true`). Every runtime, including the owner, routes through its
 * `StorageConnection`; the owner reaches itself through the in-process debug
 * port.
 */
export class ExternalStorage extends WorkerEntrypoint<Env, StorageTarget> {
  constructor(ctx: ExecutionContext<StorageTarget>, env: Env) {
    super(ctx, env);
    const target = ctx.props;
    const connection = env.STORAGE_CONNECTION.get(env.STORAGE_CONNECTION.idFromName(target.scope));

    return new Proxy(this, {
      get: (_, prop) => {
        if (Reflect.has(this, prop)) {
          return Reflect.get(this, prop);
        }
        // workerd probes `scheduled` on every request; storage has none.
        if (typeof prop !== "string" || HANDLER_RESERVED_KEYS.has(prop) || prop === "scheduled") {
          return undefined;
        }
        if (target.rpcProperties?.includes(prop)) {
          return new ExternalRpcTarget(() => connection.property(target, prop) as object);
        }
        return (...args: unknown[]) => connection.call(target, prop, args);
      },
    });
  }

  fetch(request: Request): Promise<Response> {
    const headers = new Headers(request.headers);
    headers.set(HEADER_STORAGE_TARGET, JSON.stringify(this.ctx.props));
    return this.env.STORAGE_CONNECTION.get(
      this.env.STORAGE_CONNECTION.idFromName(this.ctx.props.scope),
    ).fetch(new Request(request, { headers }));
  }
}
