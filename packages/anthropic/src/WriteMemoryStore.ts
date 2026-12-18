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
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const memory = yield* Anthropic.WriteMemoryStore(Preferences);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* memory.put("/preferences/units.md", "Use metric units.");
 *         return yield* HttpServerResponse.json({ saved: true });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.WriteMemoryStoreHttp)),
 * ) {}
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
