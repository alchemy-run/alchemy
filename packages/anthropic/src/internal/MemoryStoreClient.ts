/**
 * The runtime clients behind the memory store bindings: memories addressed
 * by path, over the distilled memory store operations.
 */
import * as memoryStores from "@distilled.cloud/anthropic/unstable/beta_memory_stores";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { AnthropicAuth } from "../AnthropicBindings.ts";
import { MANAGED_AGENTS_BETA } from "./Ownership.ts";

/** A document in a memory store. */
export interface MemoryDocument {
  /** The memory's id (`mem_…`). */
  memoryId: string;
  /** The document's path in the store. */
  path: string;
  /** The document's text. */
  content: string;
  /** SHA-256 of the content, hex. */
  contentSha256: string;
  /** When the document last changed, RFC 3339. */
  updatedAt: string;
}

/** Read the documents in a memory store. */
export interface ReadMemoryStoreClient {
  /** The document at this path, or `undefined`. */
  get(
    path: string,
  ): Effect.Effect<MemoryDocument | undefined, memoryStores.ListMemoriesError, RuntimeContext>;
  /**
   * The documents under a directory, oldest first, read page by page as the
   * stream is pulled. The prefix must end with `/`.
   * @default "/"
   */
  list(
    pathPrefix?: string,
  ): Stream.Stream<MemoryDocument, memoryStores.ListMemoriesError, RuntimeContext>;
  /**
   * The store's history, newest first: every write, rename and delete, with
   * who made it. Each version carries the document's content at that point.
   */
  versions(
    options?: ListMemoryVersionsOptions,
  ): Stream.Stream<MemoryVersion, memoryStores.ListMemoryVersionsError, RuntimeContext>;
  /** One version by id (`memver_…`), or `undefined`. */
  version(
    versionId: string,
  ): Effect.Effect<MemoryVersion | undefined, memoryStores.GetMemoryVersionError, RuntimeContext>;
}

/** One past state of a document: the write, rename or delete that produced it. */
export type MemoryVersion = memoryStores.BetaManagedAgentsMemoryVersion;

/** Which versions to list. */
export interface ListMemoryVersionsOptions {
  /** Only versions of this memory (`mem_…`). */
  memoryId?: string;
  /** Only versions a session wrote. */
  sessionId?: string;
  /** Only `created`, `modified` or `deleted` versions. */
  operation?: "created" | "modified" | "deleted";
}

/** Write the documents in a memory store. */
export interface WriteMemoryStoreClient {
  /** Writes a document at a path: creates it, or replaces what is there. */
  put(
    path: string,
    content: string,
  ): Effect.Effect<MemoryDocument, memoryStores.CreateMemoryError, RuntimeContext>;
  /** Deletes the document at a path. Deleting one that is gone succeeds. */
  delete(path: string): Effect.Effect<void, memoryStores.DeleteMemoryError, RuntimeContext>;
  /**
   * Erases the content of one past version, keeping the record that it
   * existed: for a secret or personal data that was written by mistake.
   * The version a document currently has cannot be redacted.
   */
  redactVersion(
    versionId: string,
  ): Effect.Effect<MemoryVersion, memoryStores.RedactMemoryVersionError, RuntimeContext>;
}

const toDocument = (memory: memoryStores.BetaManagedAgentsMemory): MemoryDocument => ({
  memoryId: memory.id,
  path: memory.path,
  content: memory.content ?? "",
  contentSha256: memory.content_sha256,
  updatedAt: memory.updated_at,
});

const isMemory = (
  item: memoryStores.BetaManagedAgentsMemoryListItem,
): item is memoryStores.BetaManagedAgentsMemory => item.type === "memory";

const memoriesUnder = (auth: AnthropicAuth, storeId: Effect.Effect<string>, pathPrefix: string) =>
  Stream.unwrap(
    Effect.map(storeId, (memory_store_id) =>
      auth.authorizeStream(
        memoryStores.listMemories.items({
          memory_store_id,
          path_prefix: pathPrefix,
          view: "full",
          anthropicBeta: MANAGED_AGENTS_BETA,
        }),
      ),
    ),
  ).pipe(Stream.filter(isMemory));

/** The memory at an exact path: the API lists by directory, so list the parent and match. */
const memoryAt = (auth: AnthropicAuth, storeId: Effect.Effect<string>, path: string) =>
  memoriesUnder(auth, storeId, path.slice(0, path.lastIndexOf("/") + 1)).pipe(
    Stream.filter((memory) => memory.path === path),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

export const makeReadMemoryStoreClient = (
  auth: AnthropicAuth,
  storeId: Effect.Effect<string>,
): ReadMemoryStoreClient => ({
  get: (path) =>
    memoryAt(auth, storeId, path).pipe(
      Effect.map((memory) => (memory === undefined ? undefined : toDocument(memory))),
    ),
  list: (pathPrefix = "/") => memoriesUnder(auth, storeId, pathPrefix).pipe(Stream.map(toDocument)),
  versions: (options) =>
    Stream.unwrap(
      Effect.map(storeId, (memory_store_id) =>
        auth.authorizeStream(
          memoryStores.listMemoryVersions.items({
            memory_store_id,
            memory_id: options?.memoryId,
            session_id: options?.sessionId,
            operation: options?.operation,
            view: "full",
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      ),
    ),
  version: (versionId) =>
    Effect.flatMap(storeId, (memory_store_id) =>
      auth
        .authorize(
          memoryStores.getMemoryVersion({
            memory_store_id,
            memory_version_id: versionId,
            view: "full",
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        )
        .pipe(
          Effect.map((version): MemoryVersion | undefined => version),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
    ),
});

export const makeWriteMemoryStoreClient = (
  auth: AnthropicAuth,
  storeId: Effect.Effect<string>,
): WriteMemoryStoreClient => {
  const update = (memory: memoryStores.BetaManagedAgentsMemory, content: string) =>
    auth.authorize(
      memoryStores.updateMemory({
        memory_store_id: memory.memory_store_id,
        memory_id: memory.id,
        view: "full",
        content,
        anthropicBeta: MANAGED_AGENTS_BETA,
      }),
    );
  return {
    put: Effect.fn("Anthropic.WriteMemoryStore.put")(function* (path, content) {
      const existing = yield* memoryAt(auth, storeId, path);
      if (existing !== undefined) return toDocument(yield* update(existing, content));
      const memory_store_id = yield* storeId;
      const created = yield* auth
        .authorize(
          memoryStores.createMemory({
            memory_store_id,
            view: "full",
            path,
            content,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        )
        .pipe(
          Effect.map((memory): memoryStores.BetaManagedAgentsMemory | undefined => memory),
          // A concurrent put created it first: write ours over it.
          Effect.catchTag("Conflict", () => Effect.undefined),
        );
      if (created !== undefined) return toDocument(created);
      const raced = yield* memoryAt(auth, storeId, path);
      // Created and deleted again between the two calls: create it after all.
      const written =
        raced !== undefined
          ? yield* update(raced, content)
          : yield* auth.authorize(
              memoryStores.createMemory({
                memory_store_id,
                view: "full",
                path,
                content,
                anthropicBeta: MANAGED_AGENTS_BETA,
              }),
            );
      return toDocument(written);
    }),
    delete: Effect.fn("Anthropic.WriteMemoryStore.delete")(function* (path) {
      const existing = yield* memoryAt(auth, storeId, path);
      if (existing === undefined) return;
      yield* auth
        .authorize(
          memoryStores.deleteMemory({
            memory_store_id: existing.memory_store_id,
            memory_id: existing.id,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        )
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),
    redactVersion: (versionId) =>
      Effect.flatMap(storeId, (memory_store_id) =>
        auth.authorize(
          memoryStores.redactMemoryVersion({
            memory_store_id,
            memory_version_id: versionId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      ),
  };
};
