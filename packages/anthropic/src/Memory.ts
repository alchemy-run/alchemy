import * as memoryStores from "@distilled.cloud/anthropic/unstable/beta_memory_stores";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AnthropicUnexpectedResponse } from "./Errors.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface MemoryProps {
  /**
   * Id of the memory store the document lives in (`memstore_…`). Changing
   * it replaces the memory.
   */
  memoryStore: string;
  /**
   * The document's path in the store, starting with `/`, e.g.
   * `/preferences/formatting.md`. Unique within the store. Changing it
   * moves the document.
   */
  path: string;
  /** The document's text. */
  content: string;
}

export interface MemoryAttributes {
  /** The memory's id (`mem_…`). */
  memoryId: string;
  /** Id of the store the memory lives in. */
  memoryStoreId: string;
  /** The memory's path in the store. */
  path: string;
  /** SHA-256 of the content, hex. */
  contentSha256: string;
  /** Id of the version that holds the current content (`memver_…`). */
  memoryVersionId: string;
}

export interface Memory extends Resource<
  "Anthropic.Memory",
  MemoryProps,
  MemoryAttributes,
  never,
  Providers
> {}

/**
 * A document in a {@link MemoryStore}: text at a path, which an agent with
 * the store attached reads like a file. Use it to seed a store with what
 * every session should know from the start.
 *
 * Agents can edit and delete memories. A deploy writes the declared content
 * back, so declare only documents you mean to own; leave the ones agents
 * maintain to the agents.
 *
 * Memories carry no metadata, so Alchemy recognises the ones it created by
 * its own state. A document already at the path is reported as unowned and
 * taken over only with `--adopt`.
 * @see https://platform.claude.com/docs/en/managed-agents/memory
 *
 * ### Creating a Memory
 * **Example:** Seed a store with a house style
 * ```typescript
 * const store = yield* Anthropic.MemoryStore("Preferences", {
 *   description: "Per-user preferences and project context.",
 * });
 * yield* Anthropic.Memory("Formatting", {
 *   memoryStore: store.memoryStoreId,
 *   path: "/formatting_standards.md",
 *   content: "All reports use GAAP formatting. Dates are ISO-8601.",
 * });
 * ```
 *
 * @resource
 * @product Memory Store
 */
export const Memory = Resource<Memory>("Anthropic.Memory");

const toAttributes = (memory: memoryStores.BetaManagedAgentsMemory): MemoryAttributes => ({
  memoryId: memory.id,
  memoryStoreId: memory.memory_store_id,
  path: memory.path,
  contentSha256: memory.content_sha256,
  memoryVersionId: memory.memory_version_id,
});

/** A memory with its content by id; `undefined` when it, or its store, is gone. */
const observeMemory = (memoryStoreId: string, memoryId: string) =>
  memoryStores
    .getMemory({
      memory_store_id: memoryStoreId,
      memory_id: memoryId,
      view: "full",
      anthropicBeta: MANAGED_AGENTS_BETA,
    })
    .pipe(
      Effect.map((memory): memoryStores.BetaManagedAgentsMemory | undefined => memory),
      Effect.catchTag("NotFound", () => Effect.undefined),
    );

const isMemory = (
  item: memoryStores.BetaManagedAgentsMemoryListItem,
): item is memoryStores.BetaManagedAgentsMemory => item.type === "memory";

/** The memory at an exact path; `undefined` when there is none, or the store is gone. */
const findMemoryAtPath = (memoryStoreId: string, path: string) =>
  memoryStores.listMemories
    .items({
      memory_store_id: memoryStoreId,
      // The API takes directory prefixes only: list the parent, match the path.
      path_prefix: path.slice(0, path.lastIndexOf("/") + 1),
      view: "full",
      anthropicBeta: MANAGED_AGENTS_BETA,
    })
    .pipe(
      Stream.filter(isMemory),
      Stream.filter((memory) => memory.path === path),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      Effect.catchTag("NotFound", () => Effect.undefined),
    );

export const MemoryProvider = () =>
  Provider.effect(
    Memory,
    Effect.gen(function* () {
      return {
        stables: ["memoryId", "memoryStoreId"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output !== undefined && news.memoryStore !== output.memoryStoreId) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          if (output !== undefined) {
            const memory = yield* observeMemory(output.memoryStoreId, output.memoryId);
            return memory === undefined ? undefined : toAttributes(memory);
          }
          if (olds === undefined) return undefined;
          // No state: whatever sits at the path was not provably ours.
          const memory = yield* findMemoryAtPath(olds.memoryStore, olds.path);
          return memory === undefined ? undefined : Unowned(toAttributes(memory));
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the id in state, else the document at the path.
          let memory =
            output !== undefined
              ? yield* observeMemory(output.memoryStoreId, output.memoryId)
              : yield* findMemoryAtPath(news.memoryStore, news.path);

          // Ensure — a Conflict is a peer writing the same path: read it
          // back and fall through to the sync, which writes our content.
          if (memory === undefined) {
            yield* session.note(`Creating memory ${news.path}...`);
            const created = yield* memoryStores
              .createMemory({
                anthropicBeta: MANAGED_AGENTS_BETA,
                memory_store_id: news.memoryStore,
                view: "full",
                path: news.path,
                content: news.content,
              })
              .pipe(
                Effect.map((m): memoryStores.BetaManagedAgentsMemory | undefined => m),
                Effect.catchTag("Conflict", () => Effect.undefined),
              );
            memory = created ?? (yield* findMemoryAtPath(news.memoryStore, news.path));
            if (memory === undefined) {
              return yield* new AnthropicUnexpectedResponse({
                message: `Memory ${news.path} vanished after create`,
              });
            }
          }

          // Sync — content and path, against what the API reports.
          if (memory.content !== news.content || memory.path !== news.path) {
            memory = yield* memoryStores.updateMemory({
              anthropicBeta: MANAGED_AGENTS_BETA,
              memory_store_id: memory.memory_store_id,
              memory_id: memory.id,
              content: news.content,
              path: news.path,
            });
          }
          return toAttributes(memory);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* memoryStores
            .deleteMemory({
              memory_store_id: output.memoryStoreId,
              memory_id: output.memoryId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
