import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { makeWriteMemoryStoreClient } from "./internal/MemoryStoreClient.ts";
import type { MemoryStore } from "./MemoryStore.ts";
import { WriteMemoryStore } from "./WriteMemoryStore.ts";

/**
 * HTTP implementation of {@link WriteMemoryStore}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const memory = yield* Anthropic.WriteMemoryStore(Preferences);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.WriteMemoryStoreHttp))
 * ```
 *
 * @layer
 * @product Memory Store
 * @provides Anthropic.WriteMemoryStore
 */
export const WriteMemoryStoreHttp = Layer.succeed(
  WriteMemoryStore,
  Effect.fn("Anthropic.WriteMemoryStore")(function* (memoryStore: MemoryStore) {
    const auth = yield* bindAnthropic;
    const storeId = yield* (memoryStore.memoryStoreId as Output.Output<string, never>).asEffect();
    return makeWriteMemoryStoreClient(auth, storeId);
  }),
);
