import { DBOS, DurableObject, type WorkflowHandle } from "@dbos-inc/dbos-sdk";
import { ALCHEMY_PHASE } from "alchemy/Phase";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { CurrentStack } from "alchemy/Stack";
import {
  type InstanceServices,
  type Namespace,
  ObjectHost,
  type ObjectImpl,
  objectName,
  ObjectState,
  parseObjectName,
  type Stub,
} from "alchemy/Workers/ObjectHost";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import { Client } from "./Client.ts";
import { makeCallbacks, type Wake } from "./internal/Callbacks.ts";
import { makeStorage } from "./internal/ObjectStorage.ts";

const POLL_MS = 50;

interface Call {
  readonly method: string;
  readonly args: ReadonlyArray<unknown>;
  readonly callers: ReadonlyArray<string>;
}

// A call back into a partition that is waiting for us could never start.
const Callers = Context.Reference<ReadonlyArray<string>>("alchemy/DBOS/Callers", {
  defaultValue: () => [],
});

const invoke = (
  methods: Record<string, unknown>,
  { method, args }: Call,
): Effect.Effect<unknown, never, InstanceServices> => {
  const run = Object.hasOwn(methods, method) ? methods[method] : undefined;
  if (typeof run !== "function") return Effect.die(new Error(`Unknown object method '${method}'`));
  return run(...args);
};

// Callback deadlines and tokens must agree with the first run on replay.
const workflowClock = (clock: Clock.Clock): Clock.Clock => ({
  currentTimeMillis: Effect.promise(() => DBOS.now()),
  currentTimeNanos: Effect.promise(() => DBOS.now()).pipe(
    Effect.map((ms) => BigInt(ms) * 1_000_000n),
  ),
  currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
  currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
  monotonicTimeNanos: clock.monotonicTimeNanos,
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  sleep: (duration) =>
    Duration.isFinite(duration)
      ? Effect.promise(() => DBOS.sleep(Duration.toMillis(duration)))
      : Effect.never,
});

const runObject = Effect.fn(function* (
  object: DurableObject,
  impl: ObjectImpl,
  event: Call | Wake,
  queueName: string,
) {
  const { storage, jobs } = yield* makeStorage(object.state);
  const callbacks = yield* makeCallbacks(object, queueName, jobs);
  const background = yield* FiberSet.make<void, never>();
  const run = Effect.gen(function* () {
    const methods = yield* impl;
    return "at" in event ? yield* callbacks.fire(event) : yield* invoke(methods, event);
  });
  return yield* run.pipe(
    Effect.ensuring(FiberSet.awaitEmpty(background)),
    Effect.provideService(ObjectState, {
      storage,
      // The queue already holds back every other event on this object.
      exclusive: (effect) => effect,
      waitUntil: (effect) => Effect.asVoid(FiberSet.run(background, effect)),
    }),
    Effect.provideService(RuntimeContext, createHostRuntimeContext("DBOS")(object.objectID)),
    Effect.provide(callbacks.layer),
  );
});

const stub = <E>(
  call: (method: string, args: ReadonlyArray<unknown>) => Effect.Effect<unknown, E>,
): Stub =>
  new Proxy<Stub>(
    {},
    {
      get: (_, method) =>
        typeof method === "string" && method !== "then"
          ? (...args: ReadonlyArray<unknown>) => call(method, args)
          : undefined,
    },
  );

const addressOf = (host: string, id: string) => objectName(encodeURIComponent(host), id);

// Producers and workers must agree on the object, partition and cycle-detection keys.
const makeNamespace =
  (host: string, dispatch: (id: string, call: Call) => Promise<WorkflowHandle<unknown>>) =>
  (cls: string): Namespace => ({
    getByName: (key) => {
      // Postgres text cannot contain NUL. Escape backslashes too so names stay distinct.
      const id = objectName(cls, JSON.stringify(key).slice(1, -1));
      const address = addressOf(host, id);
      return stub(
        Effect.fn(function* (method, args) {
          const callers = yield* Callers;
          if (callers.includes(address))
            return yield* Effect.die(new Error(`Cyclic call to '${address}'`));
          const handle = yield* Effect.tryPromise(() =>
            dispatch(id, { method, args, callers: [...callers, address] }),
          );
          return yield* Effect.tryPromise(() => handle.getResult({ pollingIntervalMs: POLL_MS }));
        }),
      );
    },
  });

/**
 * Use the same object classes in a producer process without launching DBOS.
 * Only the remote worker builds their implementations.
 */
export const layerRemoteObjectHost = (name: string) =>
  Layer.effect(
    ObjectHost,
    Effect.gen(function* () {
      const client = yield* Client;
      const namespace = makeNamespace(name, (id, call) =>
        client.enqueue(
          {
            queueName: `alchemy/${name}`,
            queuePartitionKey: id,
            objectName: name,
            objectID: id,
            workflowName: "dispatch",
          },
          call,
        ),
      );
      return ObjectHost.of({
        name,
        declare: (cls) => Effect.succeed(namespace(encodeURIComponent(cls))),
      });
    }),
  );

/**
 * Host Alchemy objects in a DBOS application. Build this Layer and declare
 * its classes before `DBOS.launch()`. The application owns DBOS startup and
 * shutdown. Every worker must declare the same classes.
 *
 * Each call is a workflow. DBOS runs one workflow at a time per object,
 * including its callbacks. A call builds a fresh instance, so keep anything
 * that must survive a call in `ObjectState.storage`. Put external effects
 * in DBOS steps so replay won't repeat them. An AI harness must persist
 * session history across calls.
 *
 * **Example:** A process with one DBOS object per session
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as DBOS from "@alchemy.run/dbos";
 * import * as Layer from "effect/Layer";
 * import { TriageLive } from "./Triage.ts";
 *
 * export const Sessions = AI.ObjectSessions(TriageLive).pipe(
 *   Layer.provide(DBOS.layerObjectHost("Sessions")),
 * );
 * ```
 *
 * @layer
 * @provides ObjectHost
 * @peer @dbos-inc/dbos-sdk
 */
export const layerObjectHost = (name: string): Layer.Layer<ObjectHost> =>
  Layer.effect(
    ObjectHost,
    Effect.gen(function* () {
      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      const classes = new Map<string, ObjectImpl>();
      const queueName = `alchemy/${name}`;

      class Hosted extends DurableObject {
        dispatch(event: Call | Wake): Promise<unknown> {
          const parsed = parseObjectName(this.objectID);
          const impl = parsed && classes.get(parsed.className);
          if (!impl) throw new Error(`No class for '${this.objectID}'`);

          return runObject(this, impl, event, queueName).pipe(
            Effect.provideService(
              Callers,
              "callers" in event ? event.callers : [addressOf(name, this.objectID)],
            ),
            Effect.updateService(Clock.Clock, workflowClock),
            Random.withSeed(DBOS.workflowID!),
            Effect.scoped,
            runPromise,
          );
        }
      }

      // A plan may build the Layer repeatedly in the same process. Only a
      // running application should touch DBOS's process-wide registry.
      if ((yield* CurrentStack) === undefined || (yield* ALCHEMY_PHASE) === "runtime") {
        DBOS.registerDurableObject(Hosted, { name, workflows: { dispatch: {} } });
        DBOS.registerLifecycleCallback({
          initialize: () =>
            DBOS.registerQueue(queueName, {
              partitionConcurrency: 1,
              minPollingIntervalMs: POLL_MS,
            }).then(() => undefined),
        });
      }

      const namespace = makeNamespace(name, (id, call) =>
        DBOS.startWorkflow(Hosted.ref(id), {
          queueName,
          enqueueOptions: { queuePartitionKey: id },
        }).dispatch(call),
      );

      return ObjectHost.of({
        name,
        declare: (cls, impl) =>
          Effect.sync(() => {
            const key = encodeURIComponent(cls);
            // Several consumers can yield the same Durable Object class.
            const previous = classes.get(key);
            if (previous !== undefined && previous !== impl)
              throw new Error(`Duplicate object class '${cls}'`);
            classes.set(key, impl);
            return namespace(key);
          }),
      });
    }),
  );
