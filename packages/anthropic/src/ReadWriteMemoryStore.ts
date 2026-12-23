import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type {
  ReadMemoryStoreClient,
  WriteMemoryStoreClient,
} from "./internal/MemoryStoreClient.ts";
import type { MemoryStore } from "./MemoryStore.ts";

/**
 * Read and write the documents in a {@link MemoryStore} from your own
 * code.
 *
 * Claude API keys have no scopes, so the split between reading and writing
 * is in the client your code gets, not in what the host's key could do.
 *
 * ### Reading and writing memories
 * **Example:** Append to a document
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const memory = yield* Anthropic.ReadWriteMemoryStore(Preferences);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const log = yield* memory.get("/log.md");
 *         yield* memory.put("/log.md", `${log?.content ?? ""}\n- signed up`);
 *         return yield* HttpServerResponse.json({ logged: true });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadWriteMemoryStoreHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Memory Store
 */
export interface ReadWriteMemoryStore extends Binding.Service<
  ReadWriteMemoryStore,
  "Anthropic.ReadWriteMemoryStore",
  (memoryStore: MemoryStore) => Effect.Effect<ReadMemoryStoreClient & WriteMemoryStoreClient>
> {}

export const ReadWriteMemoryStore = Binding.Service<ReadWriteMemoryStore>(
  "Anthropic.ReadWriteMemoryStore",
);
