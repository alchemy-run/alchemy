/**
 * The runtime clients behind the Files bindings, over the distilled Files
 * operations.
 */
import * as files from "@distilled.cloud/anthropic/files";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as Stream from "effect/Stream";
import type { AnthropicAuth } from "../AnthropicBindings.ts";

/** A file in the workspace: its id, name, type and size. */
export type FileMetadata = files.FileMetadataSchema;

/** What to upload. */
export interface UploadFileOptions {
  /**
   * The file's content. Pass a `File` to give it a name and a media type;
   * bytes alone upload as an unnamed `application/octet-stream`.
   */
  file: Blob | Uint8Array | ArrayBuffer;
  /**
   * Seconds until the file is deleted.
   * @default the file is kept until you delete it
   */
  expiresInSeconds?: number;
}

/** Read the files in the workspace. */
export interface ReadFilesClient {
  /** The file with this id (`file_…`), or `undefined`. */
  get(
    fileId: string,
  ): Effect.Effect<FileMetadata | undefined, files.GetFileMetadataError, RuntimeContext>;
  /** The workspace's files, read page by page as the stream is pulled. */
  list(): Stream.Stream<FileMetadata, files.ListFilesError, RuntimeContext>;
  /**
   * A file's bytes, streamed as they arrive. Only files a tool or a skill
   * produced can be downloaded; one you uploaded fails with `BadRequest`.
   */
  download(
    fileId: string,
  ): Stream.Stream<
    Uint8Array,
    files.DownloadFileError | HttpClientError.HttpClientError,
    RuntimeContext
  >;
}

/** Upload and delete files in the workspace. */
export interface WriteFilesClient {
  /** Uploads a file and returns it with its id. */
  upload(
    options: UploadFileOptions,
  ): Effect.Effect<FileMetadata, files.UploadFileError, RuntimeContext>;
  /** Deletes a file. Deleting one that is gone succeeds. */
  delete(fileId: string): Effect.Effect<void, files.DeleteFileError, RuntimeContext>;
}

export const makeReadFilesClient = (auth: AnthropicAuth): ReadFilesClient => ({
  get: (fileId) =>
    auth.authorize(files.getFileMetadata({ file_id: fileId })).pipe(
      Effect.map((file): FileMetadata | undefined => file),
      Effect.catchTag("NotFound", () => Effect.undefined),
    ),
  list: () => auth.authorizeStream(files.listFiles.items({})),
  download: (fileId) =>
    Stream.unwrap(
      auth
        .authorize(files.downloadFile({ file_id: fileId }))
        .pipe(Effect.map((response) => response.body)),
    ),
});

export const makeWriteFilesClient = (auth: AnthropicAuth): WriteFilesClient => ({
  upload: (options) =>
    auth.authorize(
      files.uploadFile({ file: options.file, expires_in_seconds: options.expiresInSeconds }),
    ),
  delete: (fileId) =>
    auth.authorize(files.deleteFile({ file_id: fileId })).pipe(
      Effect.asVoid,
      Effect.catchTag("NotFound", () => Effect.void),
    ),
});
