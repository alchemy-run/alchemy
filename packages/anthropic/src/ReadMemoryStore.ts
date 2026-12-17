import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ReadMemoryStoreClient } from "./internal/MemoryStoreClient.ts";
import type { MemoryStore } from "./MemoryStore.ts";

export type {
  ListMemoryVersionsOptions,
  MemoryDocument,
  MemoryVersion,
  ReadMemoryStoreClient,
} from "./internal/MemoryStoreClient.ts";

/**
 * Read the documents in a {@link MemoryStore} from your own code: show a
 * user what their agent remembers, or check what a session wrote.
 *
 * Claude API keys have no scopes, so the split between reading and writing
 * is in the client your code gets, not in what the host's key could do.
 *
 * ### Reading memories
 * **Example:** Read one document
 * ```typescript
 * const memory = yield* Anthropic.ReadMemoryStore(Preferences);
 * // in fetch:
 * const formatting = yield* memory.get("/formatting_standards.md");
 * ```
 *
 * **Example:** List a directory
 * ```typescript
 * const notes = yield* memory.list("/notes/").pipe(Stream.runCollect);
 * ```
 *
 * ### Reading a store's history
 * **Example:** What a session changed
 * ```typescript
 * const changes = yield* memory.versions({ sessionId }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Memory Store
 */
export interface ReadMemoryStore extends Binding.Service<
  ReadMemoryStore,
  "Anthropic.ReadMemoryStore",
  (memoryStore: MemoryStore) => Effect.Effect<ReadMemoryStoreClient>
> {}

export const ReadMemoryStore = Binding.Service<ReadMemoryStore>("Anthropic.ReadMemoryStore");
