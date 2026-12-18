/**
 * `alchemy/Workers/ObjectHost` on workerd Durable Objects: how an object's
 * implementation runs on one instance, with the instance's storage, gate,
 * alarm callbacks and hibernatable WebSockets. Shared by every engine whose
 * Durable Objects run on workerd.
 *
 * @internal
 */
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type { Callbacks } from "../../Callback.ts";
import { RuntimeContext } from "../../RuntimeContext.ts";
import {
  exclusiveWorkLeases,
  ObjectState,
  type ObjectImpl,
  type ObjectStateShape,
  WorkLeases,
} from "../ObjectHost.ts";
import { outsideAlarmPass } from "./AlarmCallback.ts";
import type { WorkerdDurableObjectState } from "./DurableObjectState.ts";
import { acceptWebSocketPair } from "./WebSocket.ts";

/** How long a run's lease lasts before another run may take it. */
const WORK_LEASE_MS = 60_000;

/** The two-stage form a workerd Durable Object class is declared in. */
export type WorkerdObjectImpl<I> = Effect.Effect<
  Effect.Effect<Record<string, unknown>, never, I | RuntimeContext | Scope.Scope>,
  never,
  I
>;

export const makeWorkerdObjectHost = <I, State extends WorkerdDurableObjectState>(engine: {
  /** The engine's Durable Object state service. */
  readonly state: Context.Key<I, State>;
  /** `alchemy/Callback` over the instance's alarm. */
  readonly callbacks: Layer.Layer<Callbacks, never, I>;
}) => {
  /** The object state a host hands an instance, over its Durable Object state. */
  const hostObjectState = (state: State, runtime: RuntimeContext["Service"]): ObjectStateShape => ({
    storage: state.storage as unknown as ObjectStateShape["storage"],
    // Durable Objects run each event in its own I/O context, so in-memory
    // coordination across events is unsafe; the platform's gate is not.
    exclusive: (effect) =>
      Effect.flatMap(
        state.blockConcurrencyWhile(() => Effect.exit(effect)),
        (exit) => exit,
      ).pipe(Effect.provideService(RuntimeContext, runtime)),
    // Background work outside the alarm pass, so a callback's alarm isn't held open by it.
    waitUntil: (effect) =>
      state
        .waitUntil(outsideAlarmPass(effect))
        .pipe(Effect.provideService(RuntimeContext, runtime)),
    sockets: {
      accept: () =>
        acceptWebSocketPair(state) as unknown as ReturnType<
          NonNullable<ObjectStateShape["sockets"]>["accept"]
        >,
      all: () =>
        state.getWebSockets() as unknown as ReturnType<
          NonNullable<ObjectStateShape["sockets"]>["all"]
        >,
    },
  });

  /** Run a host object's implementation on one Durable Object instance. */
  const onDurableObject = (impl: ObjectImpl): WorkerdObjectImpl<I> =>
    Effect.succeed(
      Effect.gen(function* () {
        const state = yield* Effect.service(engine.state);
        const runtime = yield* RuntimeContext;
        return yield* impl.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(ObjectState, hostObjectState(state, runtime)),
              // The storage refuses a stale instance's writes: leases in memory.
              Layer.succeed(WorkLeases, exclusiveWorkLeases(WORK_LEASE_MS)),
              engine.callbacks,
            ),
          ),
        );
      }),
    ) as WorkerdObjectImpl<I>;

  return { hostObjectState, onDurableObject };
};
