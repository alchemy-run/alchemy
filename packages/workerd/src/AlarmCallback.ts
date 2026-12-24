import type * as cf from "@cloudflare/workers-types";
import { CallbackError, type CallbackFactory, Callbacks } from "alchemy/Callback";
import {
  type AlarmCallbackFactory,
  makeDurableObjectCallbackFactory as makeWorkerdCallbackFactory,
  makeDurableObjectWakeFactory,
} from "alchemy/Workers/Workerd/AlarmCallback";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DurableObjectState } from "./DurableObjectState.ts";

export {
  dispatchAlarmCallbacks,
  initializeAlarmCallbacks,
  outsideAlarmPass,
} from "alchemy/Workers/Workerd/AlarmCallback";

export const makeDurableObjectCallbackFactory = (
  raw: cf.DurableObjectState,
  random: SecureRandom.SecureRandom["Service"],
): AlarmCallbackFactory => makeWorkerdCallbackFactory(raw, DurableObjectState, random);

/**
 * `alchemy/Callback` on a Durable Object's alarm: a callback an instance
 * schedules is stored with the instance and runs when its alarm fires,
 * wherever in the pool the instance runs by then.
 *
 * @layer
 * @provides Callbacks
 * @product Durable Objects
 */
export const DurableObjectCallbacks = Layer.effect(
  Callbacks,
  Effect.gen(function* () {
    const state = yield* DurableObjectState;
    // Every Worker provides SecureRandom; read it optionally so a Durable
    // Object's instance needn't name it.
    const random = yield* Effect.serviceOption(SecureRandom.SecureRandom);
    if (random._tag === "None") {
      return yield* Effect.die(
        new CallbackError({ callback: "*", message: "DurableObjectCallbacks needs SecureRandom" }),
      );
    }
    const register = makeDurableObjectCallbackFactory(
      // `unknown` skips comparing the native state's two declarations.
      state.raw as unknown as cf.DurableObjectState,
      random.value,
    );
    const make: CallbackFactory = (name, handler) =>
      Effect.map(register(name, handler), (callback) => ({
        schedule: callback.schedule,
        cancel: callback.cancel,
        getStatus: (id: string) =>
          Effect.map(
            callback.getStatus(id),
            (status) => status && { scheduledAt: status.scheduledAt, progress: status.progress },
          ),
      }));
    // A Domain outbox, or anything else that finds its own work, wakes on the
    // alarm with no job row to write, claim and delete.
    const makeWake = makeDurableObjectWakeFactory(
      state.raw as unknown as cf.DurableObjectState,
      DurableObjectState,
    );
    return { make, makeWake };
  }),
);
