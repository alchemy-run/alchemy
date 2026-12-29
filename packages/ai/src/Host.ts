/**
 * Hosting a process: each of its sessions in an instance of its own.
 *
 * A process's Layer runs every session where it is built. A host takes that
 * Layer and gives back the same process, as a client: `get(key)` is a handle
 * on the instance of that session, which builds the Layer for itself. Where
 * the instances live is the host's: this process's memory
 * ({@link MemorySessions}), or an object each on whatever provides an
 * `ObjectHost` ({@link ObjectSessions}): a Cloudflare Durable Object, a Rivet
 * actor, an Effect Cluster entity, or a platform of your own.
 *
 * @module
 */
import { hostedBy, standsFor } from "alchemy/CapabilityGraph";
import type { HttpEffect } from "alchemy/HttpEffect";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import {
  ATTACHMENT_HEADER,
  ObjectHost,
  type ObjectSocket,
  ObjectState,
  unwrapDefects,
} from "alchemy/Workers/ObjectHost";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  declared,
  HostedTypeId,
  type DeclaredProcess,
  type Hosted,
  type Session,
} from "./Process.ts";
import { SessionRequest, SessionSocket, type SessionFrame } from "./Session.ts";

/** A value that crosses from a session's instance to its callers. */
type Wire = unknown;

/** One instance: it answers the calls made to the sessions it holds. */
export interface Instance {
  readonly call: (
    key: string,
    method: string,
    args: ReadonlyArray<Wire>,
  ) => Effect.Effect<Wire, never, RuntimeContext>;
  /** One of the sessions it holds, as itself: what a socket follows and acts on. */
  readonly session: (key: string) => Session;
}

/** How to build one instance of a process, handed to whatever keeps the instances. */
export type MakeInstance = (host: {
  /**
   * Whether the instance runs apart from the code that hosts it (a Durable
   * Object), and so builds the Layer for itself. Otherwise it is the Layer
   * as the host built it.
   */
  readonly apart: boolean;
}) => Effect.Effect<Instance, never, RuntimeContext | Scope.Scope>;

/** A call to the instance that holds the session `key`, one instance per key. */
export interface Instances {
  readonly call: (
    key: string,
    method: string,
    args: ReadonlyArray<Wire>,
  ) => Effect.Effect<Wire, never, RuntimeContext>;
  /** The runtime's binding that holds the instances, when they run apart: it hosts the process. */
  readonly binding?: string;
  /**
   * Forward the current request's WebSocket upgrade to the instance of the
   * session `key`, which keeps the socket with `attachment`. Absent where
   * instances hold no sockets.
   */
  readonly connect?: (key: string, attachment: string) => HttpEffect;
}

/**
 * One instance of `process`: the sessions it serves. Apart from its host,
 * it builds the Layer for itself.
 */
const instanceOf =
  <A, E, R>(
    process: DeclaredProcess,
    layer: Layer.Layer<A, E, R>,
    /** What the Layer is built with: what the host was given, and each hosted process's client. */
    services: Context.Context<never>,
    /** The Layer as the host built it. */
    local: () => Context.Context<unknown>,
  ): MakeInstance =>
  ({ apart }) =>
    Effect.gen(function* () {
      const hosted = process[HostedTypeId];
      const own = Effect.gen(function* () {
        const scope = yield* Effect.scope;
        // What the instance itself runs with wins over what the host was given.
        const ambient = yield* Effect.context<never>();
        const setup: Array<Effect.Effect<void, never, RuntimeContext>> = [];
        // A harness is one per instance, so the Layer is built here, apart from every other build.
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- `services` holds what the Layer requires
        const context = yield* Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope).pipe(
          Effect.provideContext(
            Context.merge(
              Context.add(services, InstanceSetup, { add: (effect) => void setup.push(effect) }),
              Context.omit(InstanceSetup)(ambient),
            ),
          ),
          Effect.orDie,
        ) as Effect.Effect<Context.Context<unknown>>;
        // What a library asked to run once the instance exists: a harness opens here.
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- an instance is built inside its runtime
        for (const effect of setup) yield* effect as Effect.Effect<void>;
        return context;
      });
      const built = apart ? yield* own : local();
      const service = Context.getUnsafe(built, process as Context.Key<unknown, unknown>);

      const methods = new Map<string, ReturnType<Hosted["serve"]>>();
      return {
        session: (key) => hosted.session(service, key),
        call: (key, method, args) =>
          Effect.suspend(() => {
            let served = methods.get(key);
            if (served === undefined) methods.set(key, (served = hosted.serve(service, key)));
            const run = served[method];
            return run === undefined
              ? Effect.die(new Error(`${process.processName} has no method ${method}`))
              : run(...args);
          }),
      };
    });

/**
 * Host every process `layer` provides, each session in an instance that
 * `declare` keeps. The Layer may require the processes it provides: a model
 * it is given whose policy holds one. Inside an instance and out, they are
 * the clients this returns.
 *
 * {@link MemorySessions} and {@link ObjectSessions} are built on it. Use it to
 * keep the instances somewhere neither covers.
 */
export const make = <A, E, R, R2>(
  layer: Layer.Layer<A, E, R>,
  /** Keep the instances of the process named `name`, each built by `instance`. */
  declare: (name: string, instance: MakeInstance) => Effect.Effect<Instances, never, R2>,
  /** Set where the instances run in another resource than the one building this Layer. */
  elsewhere?: Effect.Effect<ObjectHost["Service"]["elsewhere"], never, R2>,
): Layer.Layer<A, E, Exclude<R, A> | R2> =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the build is given what `R` names, but for the processes this provides
  Layer.effectContext(
    Effect.gen(function* () {
      const ambient = Context.omit(Scope.Scope)(yield* Effect.context<never>());
      // What the Layer binds and reads belongs to whatever runs its instances.
      const remote = elsewhere === undefined ? undefined : yield* elsewhere;
      const given =
        remote?.services === undefined ? ambient : Context.merge(ambient, remote.services);
      const scope = yield* Effect.scope;
      const memoMap = yield* Layer.CurrentMemoMap;
      const instances = new Map<string, Instances>();
      // The Layer as this code built it: set once it is.
      let local: Context.Context<unknown> | undefined;
      // The Layer does not say which processes it provides, so every declared
      // one that nothing else provides gets a client. Those it turns out to
      // provide are hosted; a call to another one finds no instances.
      let clients = Context.empty() as Context.Context<never>;
      for (const process of declared.values()) {
        if (given.pipe(Context.getOption(process), Option.isSome)) continue;
        clients = Context.add(
          clients,
          process,
          process[HostedTypeId].client(
            {
              call: (key, method, ...args) => {
                const hosted = instances.get(process.processName);
                return hosted === undefined
                  ? Effect.die(new Error(`${process.processName} is not hosted here.`))
                  : hosted.call(key, method, args);
              },
              // Read when a session is served: the instances are declared by then.
              get connect() {
                return instances.get(process.processName)?.connect;
              },
            },
            () =>
              local === undefined
                ? undefined
                : Context.getUnsafe(local, process as Context.Key<unknown, unknown>),
          ) as never,
        );
      }
      const services = Context.merge(given, clients);
      // Built once here too, with the Layers around it: what it binds at
      // deploy is bound, and a model it is given is the one everything else
      // is given.
      // A caller of instances that run elsewhere holds nothing the Layer
      // needs, so it does not build it: its deploy recorded what it provides.
      const calls = remote !== undefined && remote.services === undefined;
      const built = calls
        ? undefined
        : ((yield* Layer.buildWithMemoMap(layer, memoMap, scope).pipe(
            Effect.provideContext(services),
          )) as Context.Context<unknown>);
      local = built;
      const names =
        built === undefined
          ? []
          : [...declared.values()]
              .filter((process) => built.pipe(Context.getOption(process), Option.isSome))
              .map((process) => process.processName);
      const hosts = new Set(remote === undefined ? names : yield* remote.provides(names));
      let provided = Context.empty() as Context.Context<never>;
      for (const process of declared.values()) {
        if (!hosts.has(process.processName)) continue;
        const hosted = yield* declare(
          process.processName,
          instanceOf(process, layer, services, () => local!),
        );
        instances.set(process.processName, hosted);
        const client = Context.getUnsafe(clients, process);
        // For a plan: what holds a client uses the process, which runs where its instances do.
        yield* standsFor("Process", process.processName, client);
        if (hosted.binding !== undefined) {
          yield* hostedBy("Process", process.processName, hosted.binding);
        }
        provided = Context.add(provided, process, client as never);
      }
      return provided as unknown as Context.Context<A>;
    }),
  ) as Layer.Layer<A, E, Exclude<R, A> | R2>;

/**
 * Host a process in this program's memory. Give it the process's Layer
 * with everything it needs. It gives back the same process, with its
 * sessions running here.
 *
 * The Layer may need the process it provides, as a Domain model whose
 * policy holds it does: the host provides it. Use it in tests and
 * single-process apps; `AICloudflare.DurableObjectSessions` takes the same
 * Layer.
 *
 * **Example:** A board and the process it hands issues to, in memory
 * ```typescript
 * const BoardInMemory = Board.layer(IssueWorkLive).pipe(Layer.provide(Domain.InMemory));
 *
 * const TriageInMemory = AI.MemorySessions(
 *   TriagePlayed.pipe(Layer.provide(BoardInMemory)),
 * );
 *
 * const Live = BoardInMemory.pipe(Layer.provideMerge(TriageInMemory));
 * ```
 */
export const MemorySessions = <A, E, R>(
  layer: Layer.Layer<A, E, R>,
): Layer.Layer<A, E, Exclude<R, A>> =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the Layer's own Scope holds the instance
  make(layer, (_name, instance) =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      // Every session shares the Layer as it was built here, so one instance holds them all.
      let made: Instance | undefined;
      const lock = yield* Semaphore.make(1);
      const held = lock.withPermits(1)(
        Effect.suspend(() =>
          made !== undefined
            ? Effect.succeed(made)
            : instance({ apart: false }).pipe(
                Effect.provideService(Scope.Scope, scope),
                Effect.tap((instance) => Effect.sync(() => void (made = instance))),
              ),
        ),
      );
      return {
        call: (key, method, args) =>
          Effect.flatMap(held, (instance) => instance.call(key, method, args)),
      } satisfies Instances;
    }),
  ) as Layer.Layer<A, E, Exclude<R, A>>;

/**
 * Host a process on objects: each session in an object of its own, on
 * whatever platform provides the `ObjectHost` (`alchemy/Workers/ObjectHost`).
 * Every process the Layer provides gets one class, `<Name>Process`, and
 * every session one object of it, named after the session's key. Each object
 * builds the Layer for itself, so a harness opens on that object's storage.
 *
 * Provide the platform's object host once, to the Layer the module exports
 * as its default: `Rivet.layerObjectHost`, `Cluster.layerObjectHost`, or one
 * of your own. `AICloudflare.DurableObjectSessions`, `AIRivet.DurableObjectSessions` and
 * `AICluster.EntitySessions` are this with their platform's host provided.
 *
 * **Example:** A process's sessions on Rivet
 * ```typescript
 * // src/Live.ts
 * import * as AI from "@alchemy.run/ai";
 * import * as Rivet from "@alchemy.run/rivet";
 * import * as RivetDocker from "@alchemy.run/rivet/Docker";
 * import * as Layer from "effect/Layer";
 * import { Harness } from "./Harness.ts";
 * import { EngineerLive } from "./Engineer.process.ts";
 *
 * const ControlPlane = RivetDocker.SwarmControlPlane("Rivet");
 * const Default = RivetDocker.SwarmPool("Default").pipe(Layer.provide(ControlPlane));
 *
 * export default AI.ObjectSessions(EngineerLive.pipe(Layer.provide(Harness))).pipe(
 *   Layer.provide(Rivet.layerObjectHost("Sessions", { main: import.meta.url, pool: Default })),
 * );
 * ```
 *
 * @layer
 */
export const ObjectSessions = <A, E, R>(
  layer: Layer.Layer<A, E, R>,
): Layer.Layer<A, E, Exclude<R, A> | ObjectHost> =>
  make(
    layer,
    (name, instance) =>
      Effect.gen(function* () {
        const objects = yield* ObjectHost;
        const binding = `${name}Process`.replace(/[^A-Za-z0-9_]/g, "_");
        const namespace = yield* objects.declare(
          binding,
          // Each object builds the process for itself: a harness opens on its storage.
          Effect.flatMap(instance({ apart: true }), (instance) =>
            Effect.map(socketsOf(instance), (sockets) => ({ call: instance.call, ...sockets })),
          ),
        );
        const connect = objects.connect;
        return {
          binding,
          call: (key, method, args) =>
            unwrapDefects(namespace.getByName(key).call!(key, method, args)),
          ...(connect === undefined
            ? {}
            : {
                connect: (key: string, attachment: string) => connect(namespace, key, attachment),
              }),
        } satisfies Instances;
      }),
    Effect.map(ObjectHost, (objects) => objects.elsewhere),
  );

// ---------------------------------------------------------------- sockets

const decodeSocket = Schema.decodeUnknownOption(Schema.fromJsonString(SessionSocket));
const decodeRequest = Schema.decodeUnknownOption(Schema.fromJsonString(SessionRequest));

const frame = (frame: SessionFrame) => JSON.stringify(frame);

/** How long a session is idle before its sockets stop being followed. */
const REST = "1 second";

/** The calls that give a session no work. */
const READS: ReadonlySet<string> = new Set(["status", "history", "exists"]);

/**
 * What an object does for the front ends that follow its sessions: its
 * `fetch` accepts a socket `serve` forwarded, and its socket handlers carry
 * out what a front end asks. One fiber per socket follows its session's
 * events and sends each to it.
 *
 * A socket outlives the instance: an idle object hibernates with its sockets
 * open, and loses its fibers. So the fiber ends when its session has been
 * idle for a moment, and starts again with the call or the request that
 * gives the session work. Each socket is kept with the session it follows
 * and the last item it was sent, and the instance that wakes starts
 * following again from there.
 */
const socketsOf = (instance: Instance) =>
  Effect.gen(function* () {
    const state = yield* ObjectState;
    const runtime = yield* RuntimeContext;
    const held = state.sockets;
    if (held === undefined) return {};

    /** The sockets the instance holds, with what each is kept with. */
    const sockets = Effect.map(held.all(), (all) =>
      all.flatMap((socket) => {
        const kept = socket.deserializeAttachment<SessionSocket>();
        return kept === null ? [] : [{ socket, kept }];
      }),
    );

    /** The fiber that follows a session for one socket: what stops it, and when it has ended. */
    interface Following {
      readonly stop: Deferred.Deferred<void>;
      readonly ended: Deferred.Deferred<void>;
    }
    /** By the socket's id. */
    const followers = new Map<string, Following>();
    /** How many calls each session is carrying out. */
    const acting = new Map<string, number>();
    const lock = yield* Semaphore.make(1);

    /** Stop following for the socket `id`, and wait until nothing more is sent to it. */
    const halt = (id: string) =>
      Effect.suspend(() => {
        const running = followers.get(id);
        if (running === undefined) return Effect.void;
        followers.delete(id);
        return Effect.andThen(
          Deferred.succeed(running.stop, undefined),
          Deferred.await(running.ended),
        );
      });

    /**
     * Follow a socket's session for it, from the last item it was sent: the
     * status, what it missed, what is in flight, then what happens next. Each
     * socket is followed by itself, so one that joins late and reads the
     * whole transcript costs the others nothing.
     *
     * It stops once the session has been idle for {@link REST}, so nothing
     * of it keeps an idle object awake: {@link awake} starts it again.
     */
    const follow = (socket: ObjectSocket, joined: SessionSocket) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          // The one before has sent its last frame before this one sends its first.
          yield* halt(joined.id);
          const started = yield* Deferred.make<void>();
          const self: Following = {
            stop: yield* Deferred.make<void>(),
            ended: yield* Deferred.make<void>(),
          };
          followers.set(joined.id, self);
          let kept = joined;
          let sent = 0;
          let idle = false;
          // Done while the session is idle: nothing waits on a timer while it works.
          let rested = yield* Deferred.make<void>();
          const events = instance
            .session(kept.key)
            .events({ after: kept.after })
            .pipe(
              Stream.runForEach((event) =>
                Effect.gen(function* () {
                  if (event.type !== "item" || event.seq > kept.after) {
                    // A socket that went away is closed by its handler, which stops this.
                    yield* Effect.ignoreCause(socket.send(frame(event)));
                  }
                  if (event.type === "item" && event.seq > kept.after) {
                    kept = { ...kept, after: event.seq };
                    socket.serializeAttachment(kept);
                  }
                  sent++;
                  if (event.type === "status") {
                    const was = idle;
                    idle = event.status === "idle" && event.queued.length === 0;
                    if (idle) yield* Deferred.succeed(rested, undefined);
                    else if (was) rested = yield* Deferred.make<void>();
                  }
                  yield* Deferred.succeed(started, undefined);
                }),
              ),
              // The session can no longer be followed: its front end reconnects.
              Effect.catchCause(() => Effect.ignoreCause(socket.close(1011, "The session failed"))),
            );
          /** Ends once the session is idle, was sent nothing for a while, and is asked nothing. */
          const quiet: Effect.Effect<void> = Effect.suspend(() => {
            const mark = sent;
            return Effect.andThen(Deferred.await(rested), Effect.sleep(REST)).pipe(
              Effect.flatMap(() =>
                idle && sent === mark && !acting.has(kept.key) ? Effect.void : quiet,
              ),
            );
          });
          // In the background of the instance, not of the event that started it.
          yield* state.waitUntil(
            events.pipe(
              Effect.raceFirst(quiet),
              Effect.raceFirst(Deferred.await(self.stop)),
              Effect.ensuring(
                Effect.suspend(() => {
                  if (followers.get(kept.id) === self) followers.delete(kept.id);
                  return Effect.andThen(
                    Deferred.succeed(self.ended, undefined),
                    Deferred.succeed(started, undefined),
                  );
                }),
              ),
              Effect.provideService(RuntimeContext, runtime),
            ),
          );
          // The upgrade is answered once the status is sent, so the first
          // frame a front end reads is where the session stands.
          yield* Deferred.await(started);
        }),
      );

    /**
     * Run what may give the session `key` work, with its sockets followed
     * while it runs and for as long as the work it starts takes.
     */
    const awake = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => void acting.set(key, (acting.get(key) ?? 0) + 1)),
        () =>
          Effect.andThen(
            Effect.flatMap(sockets, (all) =>
              Effect.forEach(
                all.filter(({ kept }) => kept.key === key && !followers.has(kept.id)),
                ({ socket, kept }) => follow(socket, kept),
                { discard: true },
              ),
            ),
            effect,
          ),
        () =>
          Effect.sync(() => {
            const left = (acting.get(key) ?? 1) - 1;
            if (left === 0) acting.delete(key);
            else acting.set(key, left);
          }),
      );

    // An instance that wakes with sockets open follows their sessions again.
    for (const { socket, kept } of yield* sockets) yield* follow(socket, kept);

    /** Carry out what a front end asked, if its socket may. */
    const perform = (kept: SessionSocket, request: SessionRequest) =>
      Effect.gen(function* () {
        if (!kept.allow.includes(request.type)) {
          return `This socket may not ${request.type}.`;
        }
        const session = instance.session(kept.key);
        const options =
          "requestId" in request && request.requestId !== undefined
            ? { requestId: request.requestId }
            : undefined;
        const done =
          request.type === "send"
            ? session.send(request.text, options)
            : request.type === "steer"
              ? session.steer(request.text, options)
              : request.type === "withdraw"
                ? session.withdraw(request.queued)
                : session.interrupt;
        return yield* done.pipe(
          Effect.as(undefined),
          Effect.catch((error) =>
            Effect.succeed(error._tag === "NotStarted" ? "Not started" : error.message),
          ),
        );
      });

    const fetch = Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const header = request.headers[ATTACHMENT_HEADER];
      if (header === undefined || request.headers.upgrade?.toLowerCase() !== "websocket") {
        return HttpServerResponse.empty({ status: 426, headers: { Upgrade: "websocket" } });
      }
      const kept = decodeSocket(header);
      if (Option.isNone(kept)) {
        return HttpServerResponse.text("Invalid session socket", { status: 400 });
      }
      const [response, socket] = yield* held.accept();
      socket.serializeAttachment(kept.value);
      yield* follow(socket, kept.value);
      return response;
    });

    /** A socket closed: nothing follows its session for it. */
    const gone = (socket: ObjectSocket, code: number) =>
      Effect.gen(function* () {
        const kept = socket.deserializeAttachment<SessionSocket>();
        // Not one of the session's any more, even while the instance still lists it.
        socket.serializeAttachment(null);
        if (kept !== null) yield* lock.withPermits(1)(halt(kept.id));
        yield* Effect.ignoreCause(socket.close(code, ""));
      }).pipe(Effect.ignoreCause);

    return {
      fetch,
      webSocketMessage: (socket: ObjectSocket, message: unknown) =>
        Effect.gen(function* () {
          const kept = socket.deserializeAttachment<SessionSocket>();
          if (kept === null || typeof message !== "string") return;
          const request = decodeRequest(message);
          if (Option.isNone(request)) return;
          const error = yield* awake(kept.key, perform(kept, request.value));
          yield* socket.send(
            frame({
              type: "reply",
              id: request.value.id,
              ...(error === undefined ? {} : { error }),
            }),
          );
        }).pipe(Effect.provideService(RuntimeContext, runtime), Effect.ignoreCause),
      webSocketClose: (socket: ObjectSocket) => gone(socket, 1000),
      webSocketError: (socket: ObjectSocket) => gone(socket, 1011),
      // What a call starts is pushed to the session's sockets; a read starts nothing.
      call: ((key, method, args) =>
        READS.has(method)
          ? instance.call(key, method, args)
          : awake(key, instance.call(key, method, args))) satisfies Instance["call"],
    };
  });
