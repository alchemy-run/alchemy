import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:stream", "live"];

// A deleted collection is `CollectionNotFound`; once its library is
// destroyed too, `VideoLibraryNotFound`.
const waitUntilGone = (libraryId: number, collectionId: string) =>
  stream.getCollection({ libraryId, collectionId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag(["CollectionNotFound", "VideoLibraryNotFound"], () =>
      Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, rename, and delete a collection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (name?: string) =>
        Effect.gen(function* () {
          const library = yield* Bunny.Stream.VideoLibrary("Library", {});
          const collection = yield* Bunny.Stream.Collection("Trailers", {
            libraryId: library.libraryId,
            name,
          });
          return { library, collection };
        });

      const created = yield* stack.deploy(program());
      const { libraryId } = created.library;
      const { collectionId } = created.collection;
      expect(created.collection.libraryId).toEqual(libraryId);
      expect(collectionId).toMatch(/^[0-9a-f-]{36}$/);

      const fetched = yield* stream.getCollection({ libraryId, collectionId });
      expect(fetched.name).toEqual(created.collection.name);
      expect(fetched.videoLibraryId).toEqual(libraryId);

      // The collection takes videos.
      const video = yield* stream.createVideo({ libraryId, title: "probe", collectionId });
      expect(video.collectionId).toEqual(collectionId);
      const filled = yield* stream.getCollection({ libraryId, collectionId });
      expect(filled.videoCount).toEqual(1);

      // The name changes in place.
      const renamed = yield* stack.deploy(program("Trailers 2026"));
      expect(renamed.collection.collectionId).toEqual(collectionId);
      expect(renamed.collection.name).toEqual("Trailers 2026");
      const refetched = yield* stream.getCollection({ libraryId, collectionId });
      expect(refetched.name).toEqual("Trailers 2026");
      expect(refetched.videoCount).toEqual(1);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(program("Trailers 2026"));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(libraryId, collectionId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the library changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both libraries stay deployed across the replacement.
      const program = (target: "A" | "B") =>
        Effect.gen(function* () {
          const a = yield* Bunny.Stream.VideoLibrary("LibraryA", {});
          const b = yield* Bunny.Stream.VideoLibrary("LibraryB", {});
          const collection = yield* Bunny.Stream.Collection("Moved", {
            libraryId: (target === "A" ? a : b).libraryId,
          });
          return { a, b, collection };
        });

      const first = yield* stack.deploy(program("A"));
      expect(first.collection.libraryId).toEqual(first.a.libraryId);

      const second = yield* stack.deploy(program("B"));
      expect(second.collection.libraryId).toEqual(second.b.libraryId);
      expect(second.collection.collectionId).not.toEqual(first.collection.collectionId);
      const fetched = yield* stream.getCollection({
        libraryId: second.b.libraryId,
        collectionId: second.collection.collectionId,
      });
      expect(fetched.name).toEqual(second.collection.name);
      expect(yield* waitUntilGone(first.a.libraryId, first.collection.collectionId)).toEqual(
        "gone",
      );

      // Deleting only the collection leaves its library.
      const libraries = Effect.gen(function* () {
        const a = yield* Bunny.Stream.VideoLibrary("LibraryA", {});
        const b = yield* Bunny.Stream.VideoLibrary("LibraryB", {});
        return { a, b };
      });
      yield* stack.deploy(libraries);
      expect(yield* waitUntilGone(second.b.libraryId, second.collection.collectionId)).toEqual(
        "gone",
      );
      const remaining = yield* stream.listCollections({ libraryId: second.b.libraryId });
      expect(remaining.items).toEqual([]);

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
