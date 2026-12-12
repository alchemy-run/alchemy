import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import {
  makeReadMemoryStoreClient,
  makeWriteMemoryStoreClient,
} from "./internal/MemoryStoreClient.ts";
import type { MemoryStore } from "./MemoryStore.ts";
import { ReadWriteMemoryStore } from "./ReadWriteMemoryStore.ts";

/**
 * HTTP implementation of {@link ReadWriteMemoryStore}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const memory = yield* Anthropic.ReadWriteMemoryStore(Preferences);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadWriteMemoryStoreHttp))
 * ```
 *
 * @layer
 * @product Memory Store
 * @provides Anthropic.ReadWriteMemoryStore
 */
export const ReadWriteMemoryStoreHttp = Layer.succeed(
  ReadWriteMemoryStore,
  Effect.fn("Anthropic.ReadWriteMemoryStore")(function* (memoryStore: MemoryStore) {
    const auth = yield* bindAnthropic;
    const storeId = yield* (memoryStore.memoryStoreId as Output.Output<string, never>).asEffect();
    return {
      ...makeReadMemoryStoreClient(auth, storeId),
      ...makeWriteMemoryStoreClient(auth, storeId),
    };
  }),
);
