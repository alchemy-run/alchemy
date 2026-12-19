import * as stream from "@distilled.cloud/bunny/stream";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a collection without its id or name. */
export class CollectionUnexpectedResponse extends Data.TaggedError("CollectionUnexpectedResponse")<{
  readonly message: string;
}> {}

export interface CollectionProps {
  /**
   * Id of the video library the collection lives in.
   *
   * Changing it replaces the collection, and the videos in it are deleted
   * with it.
   */
  libraryId: number;
  /**
   * Name of the collection, up to 255 characters. If omitted, a unique name
   * is generated. Renamed in place. bunny.net does not require collection
   * names to be unique.
   */
  name?: string;
}

export interface CollectionAttributes {
  /** Id of the video library the collection lives in. */
  libraryId: number;
  /** GUID of the collection. */
  collectionId: string;
  /** Name of the collection. */
  name: string;
}

/**
 * Props for {@link Collection.lookup}: find a collection this stack doesn't
 * manage by its library and name.
 */
export interface CollectionLookup {
  /** Id of the video library the collection lives in. */
  libraryId: number;
  /** Name of the collection. The first collection with this name is returned. */
  name: string;
}

export type Collection = Resource<
  "Bunny.Stream.Collection",
  CollectionProps,
  CollectionAttributes,
  never,
  Providers,
  CollectionLookup
>;

/**
 * A collection in a bunny.net Stream video library: a folder that groups
 * videos. Deleting a collection deletes the videos in it.
 *
 * A collection is owned through its video library. One found under a `name`
 * you chose, with no prior state, is treated as someone else's until you
 * deploy with `--adopt`.
 *
 * :::caution
 * Changing `libraryId` replaces the collection, and the videos in it are
 * deleted with it.
 * :::
 * @see https://docs.bunny.net/reference/collection_createcollection
 *
 * ### Creating a collection
 * **Example:** Collection in a library of the same stack
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {});
 * const trailers = yield* Bunny.Stream.Collection("Trailers", {
 *   libraryId: videos.libraryId,
 *   name: "Trailers",
 * });
 * ```
 *
 * **Example:** Collection in a library created in the dashboard
 * ```typescript
 * const videos = Bunny.Stream.VideoLibrary.lookup({ name: "marketing" });
 * const trailers = yield* Bunny.Stream.Collection("Trailers", {
 *   libraryId: videos.libraryId,
 * });
 * ```
 *
 * ### Looking up an existing collection
 * `Collection.lookup` references a collection Alchemy doesn't manage. It is
 * read during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Reference a collection by its name
 * ```typescript
 * const videos = Bunny.Stream.VideoLibrary.lookup({ name: "marketing" });
 * const webinars = Bunny.Stream.Collection.lookup({
 *   libraryId: videos.libraryId,
 *   name: "Webinars",
 * });
 * ```
 *
 * @resource
 * @product Stream
 */
export const Collection = Resource<Collection>("Bunny.Stream.Collection");

const collectionName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 64, delimiter: "-" });

export const CollectionProvider = () =>
  Provider.effect(
    Collection,
    Effect.gen(function* () {
      const create = yield* stream.createCollection;
      const get = yield* stream.getCollection;
      const update = yield* stream.updateCollection;
      const del = yield* stream.deleteCollection;
      const list = yield* stream.listCollections;

      const toAttrs = Effect.fn(function* (libraryId: number, collection: stream.CollectionModel) {
        if (!collection.guid || !collection.name) {
          return yield* new CollectionUnexpectedResponse({
            message: `bunny.net collection "${collection.name ?? collection.guid}" in video library ${libraryId} is missing its id or name`,
          });
        }
        return {
          libraryId,
          collectionId: collection.guid,
          name: collection.name,
        } satisfies CollectionAttributes;
      });

      // The list's `search` matches substrings, so filter to the exact name.
      const findByName = (libraryId: number, name: string) =>
        list.items({ libraryId, itemsPerPage: 1000, search: name }).pipe(
          Stream.filter((collection) => collection.name === name),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
          Effect.catchTag("VideoLibraryNotFound", () => Effect.undefined),
        );

      const observe = Effect.fn(function* (
        libraryId: number,
        collectionId: string | undefined,
        name: string,
      ) {
        if (collectionId !== undefined) {
          const collection = yield* get({ libraryId, collectionId }).pipe(
            Effect.catchTag(["CollectionNotFound", "VideoLibraryNotFound"], () => Effect.undefined),
          );
          if (collection) return collection;
        }
        return yield* findByName(libraryId, name);
      });

      return {
        stables: ["libraryId", "collectionId"],

        // Collections are deleted with their video library, which
        // `VideoLibrary`'s list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.libraryId !== output.libraryId) return { action: "replace" } as const;
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const libraryId = output?.libraryId ?? olds?.libraryId;
          if (libraryId === undefined) return undefined;
          const name = output?.name ?? (yield* collectionName(id, olds?.name));
          const collection = yield* observe(libraryId, output?.collectionId, name);
          if (!collection) return undefined;
          const attrs = yield* toAttrs(libraryId, collection);
          // Names aren't unique: a collection found under an explicit,
          // user-chosen name without prior state may be someone else's.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = yield* collectionName(id, news.name);

          // Observe, then ensure. bunny.net allows two collections of one
          // name, so there is no "already exists" to race on.
          const observed = yield* observe(news.libraryId, output?.collectionId, name);
          // The Stream API learns of a library a moment after the core API
          // created it; until then it answers `VideoLibraryNotFound`.
          const collection =
            observed ??
            (yield* create({ libraryId: news.libraryId, name }).pipe(
              Effect.retry({
                while: (error) => error._tag === "VideoLibraryNotFound",
                schedule: Schedule.spaced("1 second"),
                times: 10,
              }),
            ));
          const attrs = yield* toAttrs(news.libraryId, collection);

          // Sync the name, the one mutable member.
          if (attrs.name === name) return attrs;
          yield* update({ libraryId: attrs.libraryId, collectionId: attrs.collectionId, name });
          return { ...attrs, name };
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ libraryId: output.libraryId, collectionId: output.collectionId }).pipe(
            Effect.catchTag(["CollectionNotFound", "VideoLibraryNotFound"], () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ libraryId, name }) {
          const collection = yield* findByName(libraryId, name);
          return collection ? yield* toAttrs(libraryId, collection) : undefined;
        }),
      };
    }),
  );
