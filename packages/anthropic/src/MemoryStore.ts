import * as memoryStores from "@distilled.cloud/anthropic/unstable/beta_memory_stores";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  findOwned,
  hasAnyAlchemyMetadata,
  hasOwnershipMetadata,
  MANAGED_AGENTS_BETA,
  metadataPatch,
  ownershipMetadata,
  physicalName,
  userMetadata,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface MemoryStoreProps {
  /**
   * Human-readable name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates the store in place.
   */
  name?: string;
  /**
   * What the store holds. The agent reads it to decide when to look in the
   * store, so describe the contents, not the mechanism.
   */
  description?: string;
  /** Your own key-value metadata. Alchemy adds four keys of its own. */
  metadata?: Record<string, string>;
}

export interface MemoryStoreAttributes {
  /** The store's id (`memstore_…`). Attach it to a session as a resource. */
  memoryStoreId: string;
  /** The store's name. */
  name: string;
  /** The store's description. */
  description: string;
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the store was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link MemoryStore.lookup}: find a store this stack doesn't manage by its id. */
export interface MemoryStoreLookup {
  /** The store's id (`memstore_…`). */
  memoryStoreId: string;
}

export interface MemoryStore extends Resource<
  "Anthropic.MemoryStore",
  MemoryStoreProps,
  MemoryStoreAttributes,
  never,
  Providers,
  MemoryStoreLookup
> {}

/**
 * A Claude Managed Agents memory store: a set of text documents that
 * outlives a session. A session with the store attached mounts it into its
 * container, and the agent reads and writes it with its file tools, so what
 * one session learns the next one starts with.
 *
 * :::caution
 * Destroying the stack deletes the store and every memory in it, including
 * the ones agents wrote.
 * :::
 *
 * Alchemy stamps its stack, stage and logical ID into the store's metadata
 * to recognise the stores it owns.
 * @see https://platform.claude.com/docs/en/managed-agents/memory
 *
 * ### Creating a Memory Store
 * **Example:** A store of user preferences
 * ```typescript
 * const store = yield* Anthropic.MemoryStore("Preferences", {
 *   description: "Per-user preferences and project context.",
 * });
 * ```
 *
 * ### Seeding memories
 * **Example:** Start the store with a document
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
 * ### Looking up an existing store
 * **Example:** Reference a store created elsewhere
 * ```typescript
 * const store = Anthropic.MemoryStore.lookup({
 *   memoryStoreId: "memstore_01Hx8mVn3kPqRsTuWxYz5aBc",
 * });
 * ```
 *
 * @resource
 * @product Memory Store
 */
export const MemoryStore = Resource<MemoryStore>("Anthropic.MemoryStore");

const toAttributes = (store: memoryStores.BetaManagedAgentsMemoryStore): MemoryStoreAttributes => ({
  memoryStoreId: store.id,
  name: store.name,
  description: store.description,
  metadata: userMetadata(store.metadata),
  createdAt: store.created_at,
});

/** A live store by id; `undefined` when it is missing or archived. */
const observeMemoryStore = (memoryStoreId: string) =>
  memoryStores
    .getMemoryStore({ memory_store_id: memoryStoreId, anthropicBeta: MANAGED_AGENTS_BETA })
    .pipe(
      Effect.map((store): memoryStores.BetaManagedAgentsMemoryStore | undefined =>
        store.archived_at === null ? store : undefined,
      ),
      Effect.catchTag("NotFound", () => Effect.undefined),
    );

/** The store a run that crashed before saving state left behind, if any. */
const findOwnedMemoryStore = (id: string, instanceId: string) =>
  findOwned(
    id,
    instanceId,
    memoryStores.listMemoryStores.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
  );

export const MemoryStoreProvider = () =>
  Provider.effect(
    MemoryStore,
    Effect.gen(function* () {
      return {
        stables: ["memoryStoreId", "createdAt"],
        lookup: Effect.fn(function* ({ memoryStoreId }) {
          const store = yield* observeMemoryStore(memoryStoreId);
          return store === undefined ? undefined : toAttributes(store);
        }),
        read: Effect.fn(function* ({ id, instanceId, output }) {
          const store =
            output !== undefined
              ? yield* observeMemoryStore(output.memoryStoreId)
              : yield* findOwnedMemoryStore(id, instanceId);
          if (store === undefined) return undefined;
          const attrs = toAttributes(store);
          const ours =
            output !== undefined || (yield* hasOwnershipMetadata(id, instanceId, store.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const name = yield* physicalName(id, news.name, 255);
          const description = news.description ?? "";
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };

          // Observe — the id in state, else a store a crashed run stamped.
          let store =
            output !== undefined
              ? yield* observeMemoryStore(output.memoryStoreId)
              : yield* findOwnedMemoryStore(id, instanceId);

          // Ensure
          if (store === undefined) {
            yield* session.note(`Creating memory store ${name}...`);
            store = yield* memoryStores.createMemoryStore({
              anthropicBeta: MANAGED_AGENTS_BETA,
              name,
              description,
              metadata,
            });
          }

          // Sync — against what the API reports.
          const patch = metadataPatch(store.metadata, metadata);
          if (store.name !== name || store.description !== description || patch !== undefined) {
            store = yield* memoryStores.updateMemoryStore({
              anthropicBeta: MANAGED_AGENTS_BETA,
              memory_store_id: store.id,
              name,
              description,
              metadata: patch,
            });
          }
          return toAttributes(store);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* memoryStores
            .deleteMemoryStore({
              memory_store_id: output.memoryStoreId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            memoryStores.listMemoryStores.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
          );
          return Array.from(all)
            .filter((store) => hasAnyAlchemyMetadata(store.metadata))
            .map(toAttributes);
        }),
      };
    }),
  );
