import { createHash } from "node:crypto";
/**
 * Objects on an AgentCore Runtime: `alchemy/Workers/ObjectHost` with each
 * object in a runtime session of its own, which AI's sessions are built on.
 *
 * @module
 */
import * as Output from "alchemy/Output";
import { entrypointTag } from "alchemy/Runtime/Bootstrap";
import { CurrentRuntimeContext, RuntimeContext } from "alchemy/RuntimeContext";
import {
  type ListOptions,
  type Namespace,
  ObjectHost,
  type ObjectImpl,
  ObjectState,
  type ObjectStateShape,
  type ObjectStorage,
  objectName,
  reportDefects,
  type Stub,
} from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { InvokeAgentRuntime } from "./InvokeAgentRuntime.ts";
import { InvokeAgentRuntimeHttp } from "./InvokeAgentRuntimeHttp.ts";
import { Runtime, type RuntimeProps } from "./Runtime.ts";
import { RuntimeHost } from "./RuntimeHost.ts";

/** Options for {@link layerObjectHost}: the runtime's, with the module that holds the Layer. */
export interface ObjectHostOptions extends Omit<RuntimeProps, "main" | "handler"> {
  /**
   * The module whose default export is the Layer built on this host,
   * usually `import.meta.url`. The runtime's sessions load it to run the
   * objects.
   */
  readonly main: string;
}

/** The runtime was asked for an object of a class it doesn't hold. */
export class ObjectClassNotHosted extends Data.TaggedError("AgentCore.ObjectClassNotHosted")<{
  readonly message: string;
}> {}

/** What an invocation asks of the object it reaches. */
interface ObjectCall {
  readonly cls: string;
  readonly key: string;
  readonly method: string;
  readonly args: ReadonlyArray<unknown>;
}

/**
 * The session an object runs in: a microVM is one session, so every object
 * gets its own. A session's id is 33 to 256 characters.
 */
const sessionOf = (host: string, cls: string, key: string) =>
  Effect.sync(
    () =>
      `alchemy-${createHash("sha256")
        .update(`${host}/${objectName(cls, key)}`)
        .digest("hex")}`,
  );

/** An object's storage in the memory of its microVM, which lives as long as its session. */
const memoryStorage = (): ObjectStorage => {
  const entries = new Map<string, unknown>();
  const put = (keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
    Effect.sync(() => {
      if (typeof keyOrEntries === "string") entries.set(keyOrEntries, value);
      else for (const [key, entry] of Object.entries(keyOrEntries)) entries.set(key, entry);
    });
  const del = (keyOrKeys: string | ReadonlyArray<string>) =>
    Effect.sync(() =>
      typeof keyOrKeys === "string"
        ? entries.delete(keyOrKeys)
        : keyOrKeys.filter((key) => entries.delete(key)).length,
    );
  const list = <T>(options: ListOptions = {}) =>
    Effect.sync(() => {
      let keys = [...entries.keys()]
        .filter(
          (key) =>
            (options.prefix === undefined || key.startsWith(options.prefix)) &&
            (options.start === undefined || key >= options.start) &&
            (options.startAfter === undefined || key > options.startAfter) &&
            (options.end === undefined || key < options.end),
        )
        .sort();
      if (options.reverse) keys = keys.reverse();
      if (options.limit !== undefined) keys = keys.slice(0, options.limit);
      return new Map(keys.map((key) => [key, entries.get(key) as T]));
    });
  return {
    get: (key) => Effect.sync(() => entries.get(key) as never),
    put: put as ObjectStorage["put"],
    delete: del as ObjectStorage["delete"],
    list,
    // One microVM holds the object, and its calls write one at a time.
    transaction: (effect) => effect,
  };
};

/**
 * Objects on an AgentCore Runtime. Every class declared on it is held by
 * one runtime, `name`, and every object by a session of it: the object
 * `a-1` of the class `TriageProcess` runs in a microVM of its own, which the
 * runtime keeps while the object is called and stops once it has been idle
 * for the runtime's `lifecycleConfiguration`.
 *
 * Built in a caller (a Lambda Function, a container), the Layer deploys the
 * runtime and reaches each object with `InvokeAgentRuntime`, as the caller's
 * own role. The runtime's sessions load the Layer built on this one from
 * `main`, and there the same Layer holds the objects. What that Layer binds
 * lands on the runtime's role, not the caller's.
 *
 * An object's storage is its microVM's memory, and goes when its session
 * does. A call between objects inside the runtime runs in the microVM that
 * makes it.
 *
 * **Example:** A process's sessions on an AgentCore Runtime
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
 * import * as Layer from "effect/Layer";
 * import { Harness } from "./Harness.ts";
 * import { EngineerLive } from "./Engineer.process.ts";
 *
 * export default AI.ObjectSessions(EngineerLive.pipe(Layer.provide(Harness))).pipe(
 *   Layer.provide(AgentCore.layerObjectHost("Sessions", { main: import.meta.url })),
 * );
 * ```
 *
 * @layer
 * @provides ObjectHost
 */
export const layerObjectHost = (
  /** The runtime that holds every object. */
  name: string,
  options: ObjectHostOptions,
): Layer.Layer<ObjectHost, never, Providers> =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the runtime is declared dynamically; its requirements are the providers'
  Layer.effect(
    ObjectHost,
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the runtime is declared through an untyped Platform tag
    Effect.gen(function* () {
      const classes = new Map<string, ObjectImpl>();
      /** Each object of this microVM, by its name, once it is built or while it is. */
      const objects = new Map<string, Deferred.Deferred<Record<string, unknown>>>();
      /** What outlives every call: each object's scope is forked from it. */
      const hostScope = yield* Effect.scope;

      // The runtime's own services, once its Construction has run.
      let constructed: Context.Context<never> | undefined;

      /** The object `key` of `cls`, built in this microVM on its first call. */
      const objectOf = (cls: string, key: string) =>
        Effect.gen(function* () {
          const id = objectName(cls, key);
          const existing = objects.get(id);
          if (existing !== undefined) return yield* Deferred.await(existing);
          const made = yield* Deferred.make<Record<string, unknown>>();
          objects.set(id, made);
          // A build that fails fails every call waiting on it, and the next call builds again.
          return yield* build(cls).pipe(
            Effect.onExit((exit) =>
              Effect.andThen(
                Deferred.done(made, exit),
                exit._tag === "Failure" ? Effect.sync(() => objects.delete(id)) : Effect.void,
              ),
            ),
          );
        });

      /** Build an object of `cls`: its storage, its alarm and its methods. */
      const build = (cls: string) =>
        Effect.gen(function* () {
          const impl = classes.get(cls);
          if (impl === undefined) {
            return yield* Effect.die(
              new ObjectClassNotHosted({
                message: `AWS.BedrockAgentCore.Runtime '${name}' holds no class '${cls}'.`,
              }),
            );
          }
          const scope = yield* Scope.fork(hostScope);
          const storage = memoryStorage();
          const lock = yield* Semaphore.make(1);
          // The object's alarm is a timer in its microVM.
          let timer: Fiber.Fiber<void> | undefined;
          let due: number | null = null;
          const callbacks = storageCallbacks(storage, {
            get: Effect.sync(() => due),
            set: (at) =>
              Effect.gen(function* () {
                due = at;
                if (timer !== undefined) yield* Fiber.interrupt(timer);
                timer = yield* Effect.forkIn(
                  Effect.gen(function* () {
                    const now = yield* Clock.currentTimeMillis;
                    yield* Effect.sleep(Duration.millis(Math.max(0, at - now)));
                    due = null;
                    timer = undefined;
                    yield* callbacks.fire;
                  }),
                  scope,
                );
              }),
          });
          const state: ObjectStateShape = {
            storage,
            exclusive: (effect) => lock.withPermits(1)(effect),
            waitUntil: (effect) => effect.pipe(Effect.forkIn(scope), Effect.asVoid),
          };
          // The runtime's, from its Construction, which ran before any call.
          const runtime = yield* RuntimeContext.pipe(
            Effect.provideContext(constructed ?? Context.empty()),
            Effect.orDie,
          );
          return yield* impl.pipe(
            Effect.provideService(ObjectState, state),
            Effect.provide(callbacks.callbacks),
            Effect.provideService(Scope.Scope, scope),
            Effect.provideService(RuntimeContext, runtime),
          );
        });

      /** Call a method of an object in this microVM. */
      const callHere = (call: ObjectCall) =>
        Effect.flatMap(objectOf(call.cls, call.key), (record) => {
          const method = record[call.method];
          return typeof method === "function"
            ? (method(...call.args) as Effect.Effect<unknown>)
            : Effect.die(new Error(`${call.cls} has no method ${call.method}`));
        });

      /** The runtime, built in the microVM or declared at deploy. */
      const RuntimeTag = (Runtime as any)()(name);
      const declaration: Layer.Layer<any> = RuntimeTag.make(
        { ...options, handler: "default" },
        Effect.gen(function* () {
          // What a Layer built for the objects binds and reads lands here,
          // on the runtime, not on whichever host calls it.
          constructed = Context.omit(Scope.Scope)(yield* Effect.context<never>());
          return {
            // An invocation, in the microVM of the object's session.
            fetch: Effect.gen(function* () {
              const request = yield* HttpServerRequest;
              const call = (yield* request.json) as unknown as ObjectCall;
              const value = yield* reportDefects(callHere(call));
              return yield* HttpServerResponse.json({ value });
            }).pipe(Effect.orDie),
          };
        }),
      );

      /** Calls to a class's objects, in this microVM. */
      const here = (cls: string): Namespace => ({
        getByName: (key: string) =>
          new Proxy({} as Stub, {
            get: (_, method) =>
              typeof method === "string"
                ? (...args: ReadonlyArray<unknown>) => callHere({ cls, key, method, args })
                : undefined,
          }),
      });

      const host = yield* Effect.serviceOption(RuntimeHost);
      // The runtime's gateway builds the runtime's program as a session
      // does, for the bindings its Layers make: it serves no object.
      if (Option.isSome(host) || globalThis.__ALCHEMY_GATEWAY__) {
        // A session of the runtime: hold the objects, and hand the runtime
        // to the bootstrap, which serves it.
        const context = yield* Layer.build(declaration);
        if (Option.isSome(host)) yield* host.value.host(context);
        return ObjectHost.of({
          name,
          declare: (cls, impl) =>
            Effect.sync(() => {
              classes.set(cls, impl);
              return here(cls);
            }),
          lookup: here,
          elsewhere: {
            services: constructed,
            provides: (built) => Effect.succeed(built),
          },
        });
      }

      // A caller: deploy the runtime, and invoke its sessions.
      const deploying = !globalThis.__ALCHEMY_RUNTIME__;
      const runtime: Runtime = deploying
        ? Context.get(yield* Layer.build(declaration), entrypointTag)
        : yield* RuntimeTag;
      if (deploying) {
        // The objects' Layers are built after the runtime's Construction
        // ended, which is when its environment was read. What they bind
        // after that (a gateway's URL, a table's name) must still deploy:
        // the runtime's props share the object its context writes to.
        const declared = runtime as unknown as {
          Props: { env?: Record<string, unknown> };
          RuntimeContext: { env: Record<string, unknown> };
        };
        const live = declared.RuntimeContext.env;
        for (const [key, value] of Object.entries(declared.Props.env ?? {})) {
          if (!(key in live)) live[key] = value;
        }
        declared.Props.env = live;
      }
      const invoke = yield* InvokeAgentRuntime(runtime).pipe(
        Effect.provide(InvokeAgentRuntimeHttp),
      );
      const remote = (cls: string): Namespace => ({
        getByName: (key: string) =>
          new Proxy({} as Stub, {
            get: (_, method) =>
              typeof method === "string"
                ? (...args: ReadonlyArray<unknown>) =>
                    Effect.gen(function* () {
                      const response = yield* invoke({
                        runtimeSessionId: yield* sessionOf(name, cls, key),
                        payload: JSON.stringify({ cls, key, method, args } satisfies ObjectCall),
                      });
                      const body =
                        response.response === undefined
                          ? ""
                          : yield* response.response.pipe(Stream.decodeText(), Stream.mkString);
                      if ((response.statusCode ?? 200) >= 300) {
                        return yield* Effect.die(
                          new Error(`${name} answered ${response.statusCode}: ${body}`),
                        );
                      }
                      return body === ""
                        ? undefined
                        : (JSON.parse(body) as { value?: unknown }).value;
                    })
                : undefined,
          }),
      });
      // What the runtime's Layers provide, kept in this caller's environment.
      const caller = yield* CurrentRuntimeContext;
      const key = `AGENTCORE_OBJECTS_${name.replaceAll(/[^A-Za-z0-9]/g, "_")}`;
      const recorded = new Set<string>();
      return ObjectHost.of({
        name,
        declare: (cls) => Effect.succeed(remote(cls)),
        lookup: remote,
        elsewhere: deploying
          ? {
              services: constructed,
              provides: (built) =>
                Effect.gen(function* () {
                  for (const each of built) recorded.add(each);
                  yield* caller?.set(key, Output.literal([...recorded].join(","))) ?? Effect.void;
                  return built;
                }),
            }
          : {
              services: undefined,
              provides: () =>
                Effect.map(caller?.get<string>(key) ?? Effect.succeed(undefined), (names) =>
                  (names ?? "").split(",").filter((each) => each !== ""),
                ),
            },
      });
    }),
  ) as Layer.Layer<ObjectHost, never, Providers>;
