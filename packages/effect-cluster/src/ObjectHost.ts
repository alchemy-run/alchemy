/**
 * Objects on Effect Cluster: `alchemy/Workers/ObjectHost` on one entity,
 * which Domain's models and AI's sessions are built on.
 *
 * @module
 */
import type { HttpEffect } from "alchemy/Http";
import * as Output from "alchemy/Output";
import { decodeRpcArgs, encodeRpcArgs } from "alchemy/Rpc";
import { entrypointLayer, entrypointTag } from "alchemy/Runtime/Bootstrap";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { CurrentRuntimeContext, RuntimeContext } from "alchemy/RuntimeContext";
import { makeInputGate } from "alchemy/Workers/InputGate";
import {
  ATTACHMENT_HEADER,
  type Namespace,
  type ObjectImpl,
  instanceWorkLeases,
  ObjectHost,
  type ObjectSocket,
  ObjectState,
  type ObjectStateShape,
  objectName,
  parseObjectName,
  WorkLeases,
} from "alchemy/Workers/ObjectHost";
import { type Alarm, storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import { ClusterSchema, DeliverAt, Entity as EffectEntity, Sharding } from "effect/cluster";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as ServerRequest from "effect/http/HttpServerRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PrimaryKey from "effect/PrimaryKey";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Redacted from "effect/Redacted";
import { Rpc } from "effect/rpc";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import { SqlClient } from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { WorkflowEngine } from "effect/workflow";
import {
  Entity,
  type EntityNamespace,
  type EntityRuntimeContext,
  type HostedEntity,
  PlatformDeclaration,
} from "./Entity.ts";
import { Gateway } from "./Gateway.ts";
import {
  HasNoPool,
  InstanceDatabase,
  InstanceSockets,
  InstanceStorage,
  makeNamespace,
  RunnerHost,
  SOCKET_HEADER,
} from "./Host.ts";
import { LiveFrame, liveSocket } from "./internal/LiveSocket.ts";
import { ObjectSchema } from "./internal/ObjectSchema.ts";
import { migrate, objectStorage, type Swept } from "./internal/ObjectStorage.ts";
import { PoolHost } from "./internal/PoolHostService.ts";
import type { PoolLayer } from "./Pool.ts";
import type { Providers } from "./Providers.ts";
import { RunnerConfig } from "./RunnerConfig.ts";

export {
  migrate,
  ObjectFenced,
  objectStorage,
  type ObjectStorageOptions,
  type Swept,
  TABLE,
  VERSION_KEY,
} from "./internal/ObjectStorage.ts";

/** Whether the storage refused a commit or a read, as another runner's instance had committed. */
const isFenced = <E>(cause: Cause.Cause<E>) =>
  Predicate.isTagged(Cause.squash(cause), "Cluster.ObjectFenced");

/** How long an instance whose jobs another runner's instance cut short waits before it looks again. */
const FENCED_RETRY_MILLIS = 1_000;

/**
 * How far behind an instance's work its persisted wake stands: a runner
 * that dies with jobs stored leaves them for at most this long (and the
 * cluster's next poll) before the instance's next runner runs them.
 */
export const WAKE_BACKSTOP_MILLIS = 5_000;

/**
 * Wake an instance at `at`: a persisted message delivered when it is due,
 * so it survives restarts and moves with the instance.
 */
class Wake extends Schema.Class<Wake>("alchemy/Domain/Cluster/Wake")({
  at: Schema.Number,
  id: Schema.String,
}) {
  [DeliverAt.symbol]() {
    return DateTime.makeUnsafe(this.at);
  }
  [PrimaryKey.symbol]() {
    return `${this.at}/${this.id}`;
  }
}

export { LIVE_BACKLOG_FRAMES, LiveFrame } from "./internal/LiveSocket.ts";

/** The method a stub reaches a live read with, instead of a call. */
export const LIVE_METHOD = "~live";

/**
 * The method a stub opens a live read's WebSocket to the instance's own
 * object with, where the pool gives it one: `undefined` elsewhere.
 */
export const CONNECT_METHOD = "~connect";

/**
 * The method a stub gives the object what a live read's client sent, where
 * the caller holds the socket: the object's `webSocketMessage` runs with it.
 */
export const TELL_METHOD = "~tell";

/**
 * The socket the current `Connect` call carries: the instance's object
 * accepted it, and `accept` takes it.
 */
const ConnectCall = Context.Reference<string | undefined>("alchemy/Domain/Cluster/ConnectCall", {
  defaultValue: () => undefined,
});

/**
 * The live read the current `Live` call serves: `accept` hands its socket
 * to the object, which pushes into the call's frames.
 */
const LiveCall = Context.Reference<Queue.Queue<LiveFrame, Cause.Done> | undefined>(
  "alchemy/Domain/Cluster/LiveCall",
  { defaultValue: () => undefined },
);

/** A socket whose frames are the `Live` call's, kept by the instance while it is open. */
const rpcs = [
  Rpc.make("Call", {
    // Arguments and results cross runners as JSON text, as fetch-RPC sends them.
    payload: { method: Schema.String, args: Schema.String },
    success: Schema.String,
  }),
  Rpc.make("Wake", { payload: Wake }).annotate(ClusterSchema.Persisted, true),
  // A live read: the object pushes each frame its socket sends, and ends
  // with how the socket closed.
  Rpc.make("Live", {
    // `socket` names the read, so what its client sends can be told to it.
    payload: { attachment: Schema.String, socket: Schema.optional(Schema.String) },
    success: LiveFrame,
    stream: true,
  }),
  // What the client of a live read sent, for the read named `socket`.
  Rpc.make("Tell", { payload: { socket: Schema.String, text: Schema.String } }),
  // A live read whose WebSocket the instance's object holds: the instance
  // takes the socket the call carries, and answers the upgrade's status.
  Rpc.make("Connect", {
    payload: { attachment: Schema.String },
    success: Schema.Number,
  }),
] as const;

type ObjectRpcs = (typeof rpcs)[number];

/** The entity that holds the objects: each is one entity id of it (`Bank.AccountAggregate/a-1`). */
const entity = <const Type extends string>(type: Type): EffectEntity.Entity<Type, ObjectRpcs> =>
  EffectEntity.make(type, rpcs);

/** The host entity was asked for an object of a class it doesn't hold. */
export class ObjectClassNotHosted extends Data.TaggedError("Cluster.ObjectClassNotHosted")<{
  readonly message: string;
}> {}

/** Calls to one entity id's object, as the contract's stubs. */
const remote =
  (namespace: EntityNamespace<ObjectRpcs>) =>
  (cls: string): Namespace => ({
    getByName: (key: string) =>
      new Proxy(
        {},
        {
          get: (_, method) =>
            method === LIVE_METHOD
              ? (attachment: string, socket?: string) =>
                  Stream.unwrap(
                    Effect.map(namespace.getByName(objectName(cls, key)), (client) =>
                      client.Live({ attachment, socket }),
                    ),
                  )
              : method === TELL_METHOD
                ? (socket: string, text: string) =>
                    Effect.flatMap(namespace.getByName(objectName(cls, key)), (client) =>
                      client.Tell({ socket, text }),
                    )
                : method === CONNECT_METHOD
                  ? (request: Request, attachment: string) =>
                      namespace.connect === undefined
                        ? Effect.succeed(undefined)
                        : namespace.connect(objectName(cls, key), request, {
                            tag: "Connect",
                            payload: { attachment },
                          })
                  : (...args: ReadonlyArray<unknown>) =>
                      Effect.flatMap(namespace.getByName(objectName(cls, key)), (client) =>
                        client
                          .Call({ method: String(method), args: encodeRpcArgs(args) })
                          .pipe(Effect.map((result) => JSON.parse(result) as unknown)),
                      ),
        },
      ) as never,
  });

/**
 * Serve a WebSocket (the current request) pushed from the object that owns
 * `key`, carrying `attachment`. Where the instance has an object of its own
 * (a Durable Object), that object holds the socket. Elsewhere the caller
 * holds it: the object accepts over a `Live` call, each frame it sends is
 * written to the socket here, and each message the client sends is told to
 * the object.
 */
export const connectObject = (namespace: Namespace, key: string, attachment: string): HttpEffect =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const stub = namespace.getByName(key) as unknown as {
      readonly [LIVE_METHOD]: (
        attachment: string,
        socket: string,
      ) => Stream.Stream<LiveFrame, unknown>;
      readonly [TELL_METHOD]: (socket: string, text: string) => Effect.Effect<void, unknown>;
      readonly [CONNECT_METHOD]: (
        request: Request,
        attachment: string,
      ) => Effect.Effect<Response | undefined, unknown>;
    };
    // Where the instance has an object of its own (a Durable Object), the
    // object holds the socket, hibernating in between commits.
    const upgrade = new Request(new URL(request.url, "http://instance/"), {
      headers: request.headers as Record<string, string>,
    });
    const forwarded = yield* stub[CONNECT_METHOD](upgrade, attachment).pipe(
      Effect.filterOrFail(
        (response) => response === undefined || response.status === 101,
        (response) => new Error(`The WebSocket upgrade answered ${response?.status}`),
      ),
      // An object still running the previous deploy's code cannot upgrade.
      Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 5 }),
    );
    if (forwarded !== undefined) {
      const webSocket = (forwarded as unknown as { readonly webSocket: unknown }).webSocket;
      return HttpServerResponse.raw(
        new Response(null, { status: 101, webSocket } as ResponseInit),
        {
          status: 101,
        },
      );
    }
    const name = `${yield* Random.nextInt}.${yield* Random.nextInt}`;
    const frames = stub[LIVE_METHOD](attachment, name);
    const socket = yield* request.upgrade;
    const writer = yield* socket.writer;
    // The object has the read once its first frame is here: it can be told then.
    const accepted = yield* Deferred.make<void>();
    // What the client sends is told to the object, which answers in its
    // frames. The client closed: stop pushing.
    const closed = Effect.scoped(
      Effect.flatMap(socket.reader, ({ pull }) =>
        Effect.forever(
          Effect.flatMap(
            Effect.tap(pull, () => Deferred.await(accepted)),
            (messages) =>
              Effect.forEach(
                messages,
                // A text frame arrives as bytes on some runtimes.
                (message) =>
                  Effect.ignoreCause(
                    stub[TELL_METHOD](
                      name,
                      typeof message === "string" ? message : new TextDecoder().decode(message),
                    ),
                  ),
                { discard: true },
              ),
          ),
        ),
      ),
    ).pipe(Effect.ignore);
    yield* Effect.raceFirst(
      frames.pipe(
        Stream.runForEach((frame) =>
          Effect.andThen(
            Deferred.succeed(accepted, undefined),
            writer.write(
              frame._tag === "Frame" ? frame.text : new Socket.CloseEvent(frame.code, frame.reason),
            ),
          ),
        ),
        Effect.catchCause(() =>
          writer
            .write(new Socket.CloseEvent(1011, "The socket's object failed"))
            .pipe(Effect.ignore),
        ),
      ),
      closed,
    );
    return HttpServerResponse.empty({ status: 101 });
  }).pipe(Effect.scoped, Effect.orDie) as HttpEffect;

/** Options for {@link layerObjectHost}. */
export interface ObjectHostOptions<PoolReq> {
  /**
   * The module whose default export is the Layer built on this host,
   * usually `import.meta.url`. The pool's runners load it to run the objects.
   */
  readonly main: string;
  /** The pool whose runners run the objects, e.g. `ClusterDocker.SwarmPool("Default")`. */
  readonly pool: PoolLayer<PoolReq>;
}

/** What a runner of the pool has, once it has joined the cluster. */
export interface Joined {
  readonly engine: WorkflowEngine.WorkflowEngine["Service"];
  readonly sharding: Sharding.Sharding["Service"];
}

/**
 * The Effect Cluster side of an object host, for what is built on it and
 * needs more than objects: the cluster's workflow engine, its database.
 */
export class ClusterObjects extends Context.Service<
  ClusterObjects,
  {
    /** The entity that holds the objects. */
    readonly name: string;
    /** The shard group the pool's runners register their entities in. */
    readonly shardGroup: () => string;
    /** Set on a runner of the pool, `undefined` in a caller. */
    readonly runner:
      | {
          /** The runner's engine and Sharding, once it has joined the cluster. */
          readonly joined: Effect.Effect<Joined>;
          /** Run `effect` as the runner joins, before {@link joined} completes. */
          readonly onJoin: (
            effect: Effect.Effect<
              void,
              never,
              WorkflowEngine.WorkflowEngine | Sharding.Sharding | Scope.Scope
            >,
          ) => Effect.Effect<void>;
          /**
           * The cluster's database, where a pool has one: every object's
           * rows are in {@link TABLE}. The Durable Object pool has none, and
           * each instance keeps its rows in its own storage.
           */
          readonly database: Option.Option<Effect.Effect<SqlClient>>;
          /**
           * Say which of the objects' rows a sweep deletes from the
           * database, and how old: an instance keeps its rows in memory,
           * and reads these again once they are that old.
           */
          readonly sweeps: (rows: ReadonlyArray<Swept>) => Effect.Effect<void>;
        }
      | undefined;
  }
>()("alchemy/Cluster/ClusterObjects") {}

/**
 * The services an object host provides, over the `host` that declares and
 * looks up its classes.
 */
const hostContext = (
  name: string,
  shardGroup: () => string,
  host: ObjectHost["Service"],
  runner: ClusterObjects["Service"]["runner"],
) =>
  Context.make(ObjectHost, { ...host, name, connect: connectObject }).pipe(
    Context.add(ClusterObjects, { name, shardGroup, runner }),
  );

/**
 * What every object host is made of: the entity that holds the objects, the
 * classes declared on it, and the instance that builds the object its entity
 * id says. Where it runs, and how a caller reaches it, is what each layer
 * adds.
 */
const objectsOf = (name: string, shardGroup: () => string) =>
  Effect.gen(function* () {
    const objects = entity(name).annotate(ClusterSchema.ShardGroup, shardGroup);
    const classes = new Map<string, ObjectImpl>();
    /** The rows something sweeps from the database behind the instances. */
    const swept: Array<Swept> = [];
    // The runner's own client to the cluster's database, once it has
    // joined. Storage commits one statement at a time, so it never holds
    // a connection the cluster's own work waits for.
    const runnerSql = yield* Deferred.make<Option.Option<SqlClient>>();
    const sql = Effect.flatMap(Deferred.await(runnerSql), (shared) =>
      Option.isSome(shared)
        ? Effect.succeed(shared.value)
        : Effect.die(
            new HasNoPool({
              message: `${name} runs on a pool with no database and no storage of its own for its instances.`,
            }),
          ),
    );

    // Each instance builds the object its entity id says.
    const instance = Effect.gen(function* () {
      const address = yield* EffectEntity.CurrentAddress;
      const id = address.entityId;
      const parsed = parseObjectName(id);
      const build = parsed === undefined ? undefined : classes.get(parsed.className);
      if (build === undefined) {
        // A class this code no longer hosts, like a consumer's earlier
        // generation after a version bump. Its persisted wake-ups are
        // dropped: dying here would redeliver them forever. Only older
        // code calls it, and those calls fail.
        const notHosted = new ObjectClassNotHosted({
          message: `Cluster.Entity '${name}' holds no class for '${id}'.`,
        });
        return objects.of({
          Call: () => Effect.die(notHosted),
          Live: () =>
            Stream.make({ _tag: "Close", code: 1011, reason: notHosted.message } as const),
          Tell: () => Effect.die(notHosted),
          Connect: () => Effect.die(notHosted),
          Wake: () => Effect.void,
        });
      }
      const gate = yield* makeInputGate;
      // The instance's own object where the pool gives it one; otherwise
      // its rows in the cluster's Postgres.
      const native = yield* Effect.serviceOption(InstanceStorage);
      // The object's WebSockets, where it holds them: they outlive the instance.
      const nativeSockets = Option.getOrUndefined(yield* Effect.serviceOption(InstanceSockets));
      // A Durable Object's storage has Cloudflare's input gate already, so it
      // doesn't go through this one: a transaction's callback runs in a
      // fiber of its own, which this gate would hold behind the transaction.
      const [storage, database] = Option.isSome(native)
        ? ([native.value, undefined] as const)
        : yield* Effect.map(sql, (client) => {
            const object = `${name}/${id}`;
            return [
              objectStorage(client, object, gate, { swept: () => swept }),
              { kind: "postgres", sql: client, object } as const,
            ] as const;
          });
      const instanceScope = yield* Scope.Scope;
      const wakes = yield* objects.client;
      const persistWake = (at: number) =>
        Effect.flatMap(Random.nextInt, (n) =>
          wakes(id)
            .Wake(Wake.make({ at, id: String(n) }), { discard: true })
            .pipe(Effect.orDie),
        );
      // A Durable Object's alarm is a row of its storage and a persisted
      // wake, as the object may be evicted at any time.
      const objectAlarm = (): Alarm => ({
        set: (at) =>
          Effect.gen(function* () {
            yield* storage.put("~alarm", at);
            // A Durable Object can't receive its own message while the
            // transaction that set the alarm holds its input gate, so the
            // wake goes out once the transaction lets go.
            yield* Effect.forkIn(persistWake(at), instanceScope);
          }),
        get: storage.get<number>("~alarm").pipe(Effect.map((at) => at ?? null)),
      });
      // On a runner, the instance stays in memory, so its alarm is a timer
      // here: a job due now runs as soon as the transaction that scheduled
      // it commits, with no message through the cluster. A persisted wake
      // stands behind it for the runner dying first, sent at most once per
      // `WAKE_BACKSTOP_MILLIS` of an instance's work.
      let timer: { readonly at: number; fiber?: Fiber.Fiber<void> } | undefined;
      /** When each wake that was persisted and not yet delivered is due. */
      const persisted: Array<number> = [];
      const backstop = (due: number) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          // A wake that is due was delivered, here or to another runner's
          // instance: it stands behind nothing any more.
          for (let i = persisted.length - 1; i >= 0; i--) {
            if (persisted[i]! <= now) persisted.splice(i, 1);
          }
          const at = Math.max(due, now + WAKE_BACKSTOP_MILLIS);
          if (persisted.some((pending) => pending <= at)) return;
          persisted.push(at);
          yield* persistWake(at).pipe(
            Effect.onError(() =>
              Effect.sync(() => void persisted.splice(persisted.indexOf(at), 1)),
            ),
          );
        });
      /**
       * Run `effect` again when the storage refuses it because another
       * runner's instance committed in between: by then this instance has
       * forgotten what it read, and reads what the other left. Nothing of
       * the refused commit was written, so the call decides again, as it
       * did when each transaction took the object's lock and read what the
       * last one committed.
       */
      const afterFence = <A>(effect: Effect.Effect<A>): Effect.Effect<A> =>
        Effect.catchCauseIf(effect, isFenced, () =>
          Effect.catchCauseIf(effect, isFenced, () => effect),
        );
      /** Run the due jobs, as an event of its own. */
      const fire: Effect.Effect<void> = Effect.suspend(() => gate.call(callbacks.fire));
      /** Set the timer, and the wake behind it, for the soonest job stored. */
      const arm: Effect.Effect<void> = Effect.gen(function* () {
        const at = yield* callbacks.next;
        if (at === undefined) return;
        yield* backstop(at);
        if (timer !== undefined && timer.at <= at) return;
        const previous = timer;
        const mine: NonNullable<typeof timer> = { at };
        timer = mine;
        mine.fiber = yield* Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (at > now) yield* Effect.sleep(at - now);
          if (timer === mine) timer = undefined;
          yield* fire;
        }).pipe(
          // The wake behind it runs what this run left.
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : isFenced(cause)
                ? // Another runner's instance is at work on the object. It
                  // runs the jobs, or this one does once that one is gone:
                  // look again in a while, and not at once, so the two
                  // don't keep refusing each other's commits.
                  Effect.sleep(FENCED_RETRY_MILLIS).pipe(
                    Effect.andThen(Effect.suspend(() => arm)),
                    Effect.ignoreCause,
                    Effect.forkIn(instanceScope),
                    Effect.asVoid,
                  )
                : Effect.logWarning(`${name}/${id}: its alarm failed`, cause),
          ),
          Effect.forkIn(instanceScope),
        );
        if (previous?.fiber !== undefined) yield* Fiber.interrupt(previous.fiber);
      });
      const timerAlarm = (): Alarm => ({
        // A commit the storage refused is no failed attempt of the job.
        storageFailed: isFenced,
        set: () => arm,
        // Never armed already: `set` itself keeps the soonest.
        get: Effect.succeed(null),
      });
      const callbacks = storageCallbacks(
        storage,
        Option.isSome(native) ? objectAlarm() : timerAlarm(),
      );
      // The live reads this instance pushes to, each the stream of a `Live` call.
      const open = new Map<ObjectSocket, Queue.Queue<LiveFrame, Cause.Done>>();
      // Those of them a caller named, to tell them what their clients send.
      const named = new Map<string, Queue.Queue<LiveFrame, Cause.Done>>();
      const state: ObjectStateShape = {
        storage,
        exclusive: (effect) => gate.exclusive(effect),
        // Background work stays part of the call that started it.
        waitUntil: (effect) => Effect.asVoid(Effect.forkIn(effect, instanceScope)),
        sockets: {
          accept: () =>
            Effect.gen(function* () {
              const connecting = yield* ConnectCall;
              if (connecting !== undefined && nativeSockets !== undefined) {
                const socket = yield* nativeSockets.accept(connecting);
                if (socket !== undefined) {
                  return [HttpServerResponse.empty({ status: 101 }), socket] as const;
                }
              }
              const queue = yield* LiveCall;
              if (queue === undefined) {
                return yield* Effect.die(
                  new Error(`${id} was asked to accept outside a live read`),
                );
              }
              return [HttpServerResponse.empty({ status: 101 }), liveSocket(queue, open)] as const;
            }),
          all: () =>
            Effect.map(nativeSockets?.all ?? Effect.succeed([]), (held) => [
              ...held,
              ...open.keys(),
            ]),
        },
      };
      const record = yield* build.pipe(
        Effect.provideService(ObjectState, state),
        // The runner's storage refuses a stale instance's writes, and
        // `storageCallbacks` runs one pass at a time: no lease in storage.
        Option.isSome(native)
          ? (effect) => effect
          : Effect.provideService(WorkLeases, instanceWorkLeases),
        Effect.provide(callbacks.callbacks),
        // The rows beside the instance's, where the pool gives it no object of its own.
        database === undefined
          ? (effect) => effect
          : Effect.provideService(InstanceDatabase, database),
      );
      // Jobs an earlier instance left: run them now that this one is up.
      if (Option.isNone(native)) yield* arm;
      return objects.of({
        Call: ({ payload }) =>
          afterFence(
            gate.call(
              Effect.suspend(() => {
                const method = record[payload.method];
                return typeof method === "function"
                  ? decodeRpcArgs(payload.args).pipe(
                      Effect.orDie,
                      Effect.flatMap((args) =>
                        (method as (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>)(
                          ...args,
                        ),
                      ),
                    )
                  : Effect.die(new Error(`${id} has no method ${payload.method}`));
              }).pipe(Effect.map((result) => JSON.stringify(result ?? null))),
            ),
          ).pipe(
            // What another runner's instance left to run is this one's now.
            Effect.tapCause((cause) =>
              isFenced(cause) && Option.isNone(native)
                ? Effect.forkIn(Effect.ignoreCause(arm), instanceScope)
                : Effect.void,
            ),
          ),
        // The object accepts the read as it would a WebSocket, then pushes
        // every commit into the stream until the read ends or the caller goes.
        Live: ({ payload }) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const queue = yield* Queue.unbounded<LiveFrame, Cause.Done>();
              const fetch = record.fetch as HttpEffect | undefined;
              if (fetch === undefined) {
                return Stream.make({
                  _tag: "Close",
                  code: 1011,
                  reason: "No live reads",
                } as const);
              }
              const request = ServerRequest.fromWeb(
                new Request("http://object/", {
                  headers: { upgrade: "websocket", [ATTACHMENT_HEADER]: payload.attachment },
                }),
              );
              const response = yield* gate.call(
                fetch.pipe(
                  Effect.provideService(HttpServerRequest, request),
                  Effect.provideService(LiveCall, queue),
                  Effect.scoped,
                  Effect.orDie,
                ),
              );
              if (response.status !== 101) {
                return Stream.make({
                  _tag: "Close",
                  code: 1011,
                  reason: `HTTP ${response.status}`,
                } as const);
              }
              if (payload.socket !== undefined) named.set(payload.socket, queue);
              return Stream.fromQueue(queue).pipe(
                // The caller went away: stop pushing to it.
                Stream.ensuring(
                  Effect.sync(() => {
                    for (const [socket, of] of open) if (of === queue) open.delete(socket);
                    if (payload.socket !== undefined) named.delete(payload.socket);
                  }),
                ),
              );
            }),
          ),
        // The object reads what a live read's client sent, as it would its own socket's message.
        Tell: ({ payload }) =>
          gate.call(
            Effect.suspend(() => {
              const queue = named.get(payload.socket);
              const socket = [...open].find(([, of]) => of === queue)?.[0];
              const told = record.webSocketMessage as
                | ((socket: ObjectSocket, message: string) => Effect.Effect<void>)
                | undefined;
              return queue === undefined || socket === undefined || told === undefined
                ? Effect.void
                : told(socket, payload.text);
            }),
          ),
        // The object accepted the read's WebSocket; the instance takes it
        // as it would its own, and pushes every commit to it.
        Connect: ({ payload, headers }) =>
          Effect.gen(function* () {
            const fetch = record.fetch as HttpEffect | undefined;
            if (fetch === undefined) return 501;
            const request = ServerRequest.fromWeb(
              new Request("http://object/", {
                headers: { upgrade: "websocket", [ATTACHMENT_HEADER]: payload.attachment },
              }),
            );
            const response = yield* gate.call(
              fetch.pipe(
                Effect.provideService(HttpServerRequest, request),
                Effect.provideService(ConnectCall, headers[SOCKET_HEADER]),
                Effect.scoped,
                Effect.orDie,
              ),
            );
            return response.status;
          }),
        Wake: ({ payload }) =>
          Option.isSome(native)
            ? gate.call(
                Effect.gen(function* () {
                  const at = yield* storage.get<number>("~alarm");
                  if (at !== undefined && at <= payload.at) yield* storage.delete("~alarm");
                  yield* callbacks.fire;
                }),
              )
            : afterFence(
                gate.call(
                  Effect.gen(function* () {
                    for (let i = persisted.length - 1; i >= 0; i--) {
                      if (persisted[i]! <= payload.at) persisted.splice(i, 1);
                    }
                    // Still behind whatever is left, before it runs.
                    const next = yield* callbacks.next;
                    if (next !== undefined) yield* backstop(next);
                    yield* callbacks.fire;
                  }),
                ),
              ),
      });
    });
    return { objects, classes, swept, runnerSql, sql, instance };
  });

/** Host the entity on this runner, and hand the classes declared on it to the cluster. */
const hostOnRunner = (
  name: string,
  shardGroup: () => string,
  core: Effect.Success<ReturnType<typeof objectsOf>>,
  runner: RunnerHost["Service"],
  hosted: HostedEntity,
  database: Option.Option<unknown>,
  elsewhere?: ObjectHost["Service"]["elsewhere"],
) =>
  Effect.gen(function* () {
    const { objects, classes, swept, runnerSql, sql } = core;
    const joined = yield* Deferred.make<Joined>();
    const joining: Array<
      Effect.Effect<void, never, WorkflowEngine.WorkflowEngine | Sharding.Sharding | Scope.Scope>
    > = [];
    // What is built on the host registers while its Layer builds, before
    // the runner joins the cluster: hold it until then.
    yield* runner.host(
      hosted,
      Effect.gen(function* () {
        const engine = yield* WorkflowEngine.WorkflowEngine;
        const sharding = yield* Sharding.Sharding;
        const shared = yield* Effect.serviceOption(SqlClient);
        // The runner's storage decides whether it may create the table.
        const schema = yield* Effect.serviceOption(ObjectSchema);
        if (Option.isSome(shared)) {
          yield* Option.match(schema, {
            onNone: () => migrate,
            onSome: (it) => it.ensure,
          })(shared.value);
        }
        yield* Deferred.succeed(runnerSql, shared);
        for (const effect of joining) yield* effect;
        yield* Deferred.succeed(joined, { engine, sharding });
      }).pipe(Layer.effectDiscard),
    );
    // Inside the cluster, calls route through Effect Cluster itself.
    const self = remote(
      makeNamespace(objects as never, { url: "", token: "", service: "" }) as never,
    );
    return hostContext(
      name,
      shardGroup,
      {
        declare: (cls, impl) =>
          Effect.sync(() => {
            classes.set(cls, impl);
            return self(cls);
          }),
        lookup: self,
        elsewhere,
      },
      {
        joined: Deferred.await(joined),
        onJoin: (effect) => Effect.sync(() => void joining.push(effect)),
        database: Option.map(database, () => sql),
        sweeps: (rows) => Effect.sync(() => void swept.push(...rows)),
      },
    );
  });

/**
 * Objects on Effect Cluster. Every class declared on it is held by one
 * entity, `name`: the object `a-1` of the class `Bank.AccountAggregate` is
 * the entity id `Bank.AccountAggregate/a-1`, on whichever runner holds its
 * shard. Its storage is rows of the cluster's Postgres, read once into the
 * instance's memory and written one statement a commit, through the
 * runner's own connections. Its alarm is a timer on the runner, with a
 * persisted message behind it for a runner that dies first.
 *
 * Built in a caller (a container, a Lambda, a Worker), the Layer deploys
 * that entity to `pool` and reaches it through the pool's gateway. The
 * pool's runners load the Layer built on this one from `main`, and there the
 * same Layer holds the entity.
 *
 * It is the entrypoint of everything built on objects: provide it once, to
 * the Layer the module exports as its default. `DomainCluster.layerEntities()`
 * puts a Domain model on it, and `AI.ObjectSessions` a process's sessions.
 *
 * **Example:** A model and a process's sessions on one entity
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
 * import * as Cluster from "@alchemy.run/effect-cluster";
 * import * as ClusterDocker from "@alchemy.run/effect-cluster/Docker";
 * import * as Layer from "effect/Layer";
 * import { Harness } from "./Harness.ts";
 * import { Board, IssueWorkLive } from "./Board.model.ts";
 * import { TriageLive } from "./Triage.process.ts";
 *
 * export const Database = ClusterDocker.Database("Cluster");
 * const Default = ClusterDocker.SwarmPool("Default").pipe(Layer.provide(Database));
 *
 * const BoardLive = Board.layer(IssueWorkLive).pipe(Layer.provide(DomainCluster.layerEntities()));
 *
 * const TriageSessions = AI.ObjectSessions(
 *   TriageLive.pipe(Layer.provide(Layer.mergeAll(Harness, BoardLive))),
 * );
 *
 * export default BoardLive.pipe(
 *   Layer.provideMerge(TriageSessions),
 *   Layer.provide(Cluster.layerObjectHost("App", { main: import.meta.url, pool: Default })),
 * );
 * ```
 *
 * @layer
 * @provides ObjectHost
 */
export const layerObjectHost = <PoolReq>(
  /** The entity that holds every object: its type in the cluster. */
  name: string,
  options: ObjectHostOptions<PoolReq>,
): Layer.Layer<ObjectHost | ClusterObjects, never, PoolReq | Providers> =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the entity is declared dynamically; its requirements are the pool's and the providers'
  Layer.effectContext(
    Effect.gen(function* () {
      // In this pool's shard group, as the runner registers its entities.
      const shardGroup = () =>
        (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
          .CLUSTER_SHARD_GROUPS ?? "default";
      const core = yield* objectsOf(name, shardGroup);
      // The entity's own services, once its Construction has run, and the
      // pool it runs on.
      let constructed: Context.Context<never> | undefined;
      let pool: PoolHost["Service"] | undefined;
      /** What a Layer built for the objects is built with: the entity's, and the platform's. */
      const hostServices = Effect.gen(function* () {
        if (constructed === undefined) return undefined;
        const platform = pool?.services === undefined ? Context.empty() : yield* pool.services;
        return Context.merge(platform, constructed) as Context.Context<never>;
      });
      const Objects = (Entity as any)()(
        core.objects,
        {
          main: options.main,
          handler: "default",
          // The objects call each other, and a call can come back to
          // the instance that made it; each instance's input gate keeps its
          // storage consistent.
          concurrency: "unbounded",
        },
        Effect.gen(function* () {
          // What a Layer built for the objects binds and reads lands here,
          // on the entity the runners hold, not on whichever host calls it.
          const context = yield* Effect.context<never>();
          const runtime = Context.getOption(context, RuntimeContext);
          const self = Context.getOption(context, entrypointTag);
          let services = Context.empty() as Context.Context<never>;
          if (Option.isSome(runtime))
            services = Context.add(services, RuntimeContext, runtime.value);
          if (Option.isSome(self)) services = Context.add(services, entrypointTag, self.value);
          constructed = services;
          pool = Option.getOrUndefined(yield* Effect.serviceOption(PoolHost));
          return core.instance;
        }).pipe(Effect.provide(options.pool)),
      );

      const runner = yield* Effect.serviceOption(RunnerHost);
      if (Option.isSome(runner)) {
        const database = yield* Config.option(Config.Redacted("CLUSTER_DATABASE_URL")).pipe(
          Effect.orDie,
        );
        // A runner of the pool: hold the entity, as the bootstrap holds an
        // exported one, with the classes declared here.
        const context = yield* Layer.build(entrypointLayer(Objects[PlatformDeclaration]));
        const hosted = (
          Context.get(context, entrypointTag).RuntimeContext as EntityRuntimeContext
        ).hosted();
        if (hosted === undefined) {
          return yield* Effect.die(
            new HasNoPool({ message: `${name} did not finish its Construction phase.` }),
          );
        }
        return yield* hostOnRunner(name, shardGroup, core, runner.value, hosted, database, {
          // A runner: the entity's own services, and what it builds is what it hosts.
          services: yield* hostServices,
          provides: (built) => Effect.succeed(built),
        });
      }

      // A caller: deploy the entity, and reach it through the gateway.
      const self = remote((yield* Objects) as EntityNamespace<ObjectRpcs>);
      const deployed = globalThis.__ALCHEMY_RUNTIME__ ? undefined : yield* hostServices;
      // What the entity's Layers provide, kept in this caller's environment.
      const caller = yield* CurrentRuntimeContext;
      const key = `CLUSTER_OBJECTS_${name.replaceAll(/[^A-Za-z0-9]/g, "_")}`;
      const recorded = new Set<string>();
      return hostContext(
        name,
        shardGroup,
        {
          declare: (cls) => Effect.succeed(self(cls)),
          lookup: self,
          elsewhere: globalThis.__ALCHEMY_RUNTIME__
            ? {
                services: undefined,
                provides: () =>
                  Effect.map(caller?.get<string>(key) ?? Effect.succeed(undefined), (names) =>
                    (names ?? "").split(",").filter((each) => each !== ""),
                  ),
              }
            : {
                services: deployed,
                provides: (built) =>
                  Effect.gen(function* () {
                    for (const each of built) recorded.add(each);
                    yield* caller?.set(key, Output.literal([...recorded].join(","))) ?? Effect.void;
                    return built;
                  }),
              },
        },
        undefined,
      );
    }),
  ) as Layer.Layer<ObjectHost | ClusterObjects, never, PoolReq | Providers>;

/**
 * Objects on a runner you launch yourself, with `Runner.launch`: the same
 * entity as {@link layerObjectHost}, hosted with no pool, no Alchemy stack and
 * no deploy. It takes the runner's settings from `Runner.layerSettings`.
 *
 * The callers that reach this runner's objects, an API you run in another
 * process, build the same model on {@link layerClient} with the same
 * `name`.
 *
 * ### Hosting a model on your own runners
 * **Example:** The runner of a Domain model
 * ```typescript
 * // runner.ts
 * import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
 * import * as Cluster from "@alchemy.run/effect-cluster";
 * import * as Runner from "@alchemy.run/effect-cluster/Runner";
 * import { NodeRuntime } from "@effect/platform-node";
 * import * as Config from "effect/Config";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 * import { Bank, BankHandlers } from "./Bank.model.ts";
 *
 * const BankLive = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(DomainCluster.layerEntities()),
 *   Layer.provide(Cluster.layerRunner("Bank")),
 * );
 *
 * const Settings = Runner.layerConfig(
 *   Config.all({
 *     databaseUrl: Config.Redacted("DATABASE_URL"),
 *     gatewayToken: Config.Redacted("GATEWAY_TOKEN"),
 *   }),
 * );
 *
 * Runner.launch(BankLive).pipe(Effect.provide(Settings), NodeRuntime.runMain);
 * ```
 *
 * @layer
 * @provides ObjectHost
 */
export const layerRunner = (
  /** The entity that holds every object: its type in the cluster. */
  name: string,
): Layer.Layer<ObjectHost | ClusterObjects, never, RunnerHost | RunnerConfig> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const config = yield* RunnerConfig;
      const shardGroup = () => config.shardGroup ?? "default";
      const core = yield* objectsOf(name, shardGroup);
      // Nothing deploys it, so nothing has run its Construction phase: the runtime
      // context its handlers read is made here, and the
      // entity is hosted as it is declared.
      const hosted: HostedEntity = {
        kind: "entity",
        entity: core.objects as never,
        instance: core.instance as never,
        context: Context.make(RuntimeContext, createHostRuntimeContext("Cluster.ObjectHost")(name)),
        options: { concurrency: "unbounded" },
      };
      return yield* hostOnRunner(
        name,
        shardGroup,
        core,
        yield* RunnerHost,
        hosted,
        Option.some(config.databaseUrl),
      );
    }),
  );

/**
 * Objects on runners you launch yourself, from a caller: an API, a job, a
 * test. Each call goes to the gateway of the runners over HTTP, so the
 * caller needs no database access and no Alchemy stack. It takes where the
 * gateway is from {@link Gateway.layer}.
 *
 * ### Calling a model on your own runners
 * **Example:** The Api side of a Domain model
 * ```typescript
 * const BankClient = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(DomainCluster.layerEntities()),
 *   Layer.provide(Cluster.layerClient("Bank")),
 * );
 *
 * const Runners = Cluster.Gateway.layerConfig(
 *   Config.all({
 *     url: Config.String("BANK_GATEWAY"),
 *     token: Config.Redacted("GATEWAY_TOKEN"),
 *   }),
 * );
 * ```
 *
 * @layer
 * @provides ObjectHost
 */
export const layerClient = (
  /** The entity that holds every object: the `name` the runners host it under. */
  name: string,
): Layer.Layer<ObjectHost | ClusterObjects, never, Gateway> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const gateway = yield* Gateway;
      const self = remote(
        makeNamespace(entity(name) as never, {
          url: gateway.url,
          token: Redacted.value(gateway.token),
        }) as never,
      );
      return hostContext(
        name,
        () => "default",
        { declare: (cls) => Effect.succeed(self(cls)), lookup: self },
        undefined,
      );
    }),
  );
