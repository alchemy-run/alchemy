import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { makeReadMemoryStoreClient } from "./internal/MemoryStoreClient.ts";
import type { MemoryStore } from "./MemoryStore.ts";
import { ReadMemoryStore } from "./ReadMemoryStore.ts";

/**
 * HTTP implementation of {@link ReadMemoryStore}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const memory = yield* Anthropic.ReadMemoryStore(Preferences);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadMemoryStoreHttp))
 * ```
 *
 * @layer
 * @product Memory Store
 * @provides Anthropic.ReadMemoryStore
 */
export const ReadMemoryStoreHttp = Layer.succeed(
  ReadMemoryStore,
  Effect.fn("Anthropic.ReadMemoryStore")(function* (memoryStore: MemoryStore) {
    const auth = yield* bindAnthropic;
    const storeId = yield* (memoryStore.memoryStoreId as Output.Output<string, never>).asEffect();
    return makeReadMemoryStoreClient(auth, storeId);
  }),
);
