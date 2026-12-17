import type { DocumentByName, SystemDataModel } from "convex/server";
import type { GenericId } from "convex/values";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Reader, StorageActions, StorageReader, StorageWriter } from "./Function.ts";

/** A stored file's ID. */
export type FileId = GenericId<"_storage">;

/** A stored file's row in the `_storage` system table. */
export type StoredFile = DocumentByName<SystemDataModel, "_storage">;

/**
 * A URL a client can `POST` a file to, valid for an hour. The upload's
 * response holds the new file's `storageId`. Needs a mutation or action.
 *
 * **Example:** Hand a browser an upload URL
 * ```typescript
 * export const GenerateUploadUrlLive = Layer.succeed(
 *   GenerateUploadUrl,
 *   Effect.fn(function* () {
 *     return yield* Convex.Storage.generateUploadUrl;
 *   }),
 * );
 * ```
 */
export const generateUploadUrl: Effect.Effect<string, never, StorageWriter> = StorageWriter.use(
  (storage) => Effect.promise(() => storage.generateUploadUrl()),
);

/** A URL that serves the file, or `None` if it doesn't exist. Any function. */
export const getUrl = (id: FileId): Effect.Effect<Option.Option<string>, never, StorageReader> =>
  StorageReader.use((storage) =>
    Effect.promise(() => storage.getUrl(id)).pipe(Effect.map(Option.fromNullishOr)),
  );

/** Delete a file. A mutation or action. */
export const deleteFile = (id: FileId): Effect.Effect<void, never, StorageWriter> =>
  StorageWriter.use((storage) => Effect.promise(() => storage.delete(id)));

/** Store a file's contents and return its ID. Only an action can. */
export const store = (
  blob: Blob,
  options?: { readonly sha256?: string },
): Effect.Effect<FileId, never, StorageActions> =>
  StorageActions.use((storage) => Effect.promise(() => storage.store(blob, options)));

/** A file's contents, or `None` if it doesn't exist. Only an action can. */
export const get = (id: FileId): Effect.Effect<Option.Option<Blob>, never, StorageActions> =>
  StorageActions.use((storage) =>
    Effect.promise(() => storage.get(id)).pipe(Effect.map(Option.fromNullishOr)),
  );

/**
 * A file's size, content type and SHA-256, from the `_storage` system table,
 * or `None` if it doesn't exist. A query or mutation.
 */
export const metadata = (id: FileId): Effect.Effect<Option.Option<StoredFile>, never, Reader> =>
  Reader.use((db) =>
    Effect.promise(() => db.system.get("_storage", id)).pipe(Effect.map(Option.fromNullishOr)),
  );
