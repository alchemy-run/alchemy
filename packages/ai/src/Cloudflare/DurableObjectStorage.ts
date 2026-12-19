/**
 * `AI.HarnessStorage` in a Durable Object.
 *
 * @module
 */
import { ObjectState } from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HarnessError } from "../Harness.ts";
import { HarnessStorage } from "../HarnessStorage.ts";

const at = (key: string) => `alchemy:harness:${key}`;

/**
 * Keep what a harness remembers in the storage of the Durable Object that
 * hosts its sessions (`AICloudflare.DurableObjectSessions`), so an object
 * that was evicted finds each session again in one read and a `requestId`
 * stays exactly-once. Deleting the object deletes it.
 *
 * **Example:** Storage for a harness in a Durable Object
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Layer from "effect/Layer";
 *
 * export const Harness = Layer.mergeAll(
 *   AIAnthropic.ManagedAgentsHarness(),
 *   AICloudflare.DurableObjectStorage,
 * );
 * ```
 *
 * @layer
 * @provides AI.HarnessStorage
 */
export const DurableObjectStorage: Layer.Layer<HarnessStorage> = Layer.effect(
  HarnessStorage,
  Effect.gen(function* () {
    // At plan time there is no object, and nothing reads the storage.
    const state = yield* Effect.serviceOption(ObjectState);
    const storage = Effect.suspend(() =>
      Option.isSome(state)
        ? Effect.succeed(state.value.storage)
        : Effect.fail(
            new HarnessError({
              message:
                "AICloudflare.DurableObjectStorage is only available inside a Durable Object",
            }),
          ),
    );
    return {
      get: (key) => Effect.flatMap(storage, (storage) => storage.get<string>(at(key))),
      // An object runs one event's storage calls at a time, so a read and
      // the write after it are not interleaved with another's.
      create: (key, value) =>
        Effect.flatMap(storage, (storage) =>
          storage.transaction(
            Effect.gen(function* () {
              if ((yield* storage.get<string>(at(key))) !== undefined) return false;
              yield* storage.put(at(key), value);
              return true;
            }),
          ),
        ),
      put: (key, value) => Effect.flatMap(storage, (storage) => storage.put(at(key), value)),
      delete: (key) => Effect.flatMap(storage, (storage) => Effect.asVoid(storage.delete(at(key)))),
    };
  }),
);
