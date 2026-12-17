import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { WriteMemoryStoreClient } from "./internal/MemoryStoreClient.ts";
import type { MemoryStore } from "./MemoryStore.ts";

export type { WriteMemoryStoreClient } from "./internal/MemoryStoreClient.ts";

/**
 * Write the documents in a {@link MemoryStore} from your own code: record
 * what a user told your app so their agent's next session starts with it.
 *
 * Claude API keys have no scopes, so the split between reading and writing
 * is in the client your code gets, not in what the host's key could do.
 *
 * ### Writing memories
 * **Example:** Save a preference
 * ```typescript
 * const memory = yield* Anthropic.WriteMemoryStore(Preferences);
 * // in fetch:
 * yield* memory.put("/preferences/units.md", "Use metric units.");
 * ```
 *
 * **Example:** Forget one
 * ```typescript
 * yield* memory.delete("/preferences/units.md");
 * ```
 *
 * ### Erasing a past version
 * **Example:** Redact a version that held a secret
 * ```typescript
 * yield* memory.redactVersion(versionId);
 * ```
 *
 * @binding
 * @product Memory Store
 */
export interface WriteMemoryStore extends Binding.Service<
  WriteMemoryStore,
  "Anthropic.WriteMemoryStore",
  (memoryStore: MemoryStore) => Effect.Effect<WriteMemoryStoreClient>
> {}

export const WriteMemoryStore = Binding.Service<WriteMemoryStore>("Anthropic.WriteMemoryStore");
