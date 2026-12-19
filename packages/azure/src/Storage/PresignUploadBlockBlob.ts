import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { BlobContainer } from "./BlobContainer.ts";
import type { PresignBlobError, PresignedBlobRequest } from "./PresignDownloadBlob.ts";
import type { UploadBlockBlob } from "./UploadBlockBlob.ts";

export interface PresignUploadBlockBlobRequest {
  /** Blob name (key) to mint a signed upload URL for. */
  blob: string;
  /**
   * Seconds the URL stays valid (at most 604800, seven days).
   * @default 900
   */
  expiresIn?: number;
  /**
   * Allow the upload to replace an existing blob. `false` signs a
   * create-only SAS, which Azure Storage refuses for a blob that exists.
   * @default true
   */
  overwrite?: boolean;
}

/**
 * Presign {@link UploadBlockBlob}: mint upload (PUT) URLs for block blobs in
 * a {@link BlobContainer}, so a browser can upload straight to the container
 * without Azure credentials and without routing the body through the host.
 *
 * The URL carries a user delegation SAS signed with a key the host's own
 * Entra identity requests, so no account key is read or stored. A SAS signs
 * no request headers: unlike an S3 presigned URL it cannot pin the upload's
 * type or size, so check those after the upload when they matter. The
 * uploader sends the returned `headers` (`x-ms-blob-type: BlockBlob`). The
 * binding assigns a custom role with `blobs/write` and `blobs/add/action` on
 * the bound container and one with
 * `blobServices/generateUserDelegationKey/action` on the account.
 *
 * ### Presigning Upload URLs
 * **Example:** A create-only upload URL
 * ```typescript
 * const presignUploadBlockBlob = yield* Azure.Storage.PresignUploadBlockBlob(uploads);
 * const upload = yield* presignUploadBlockBlob({
 *   blob: "avatars/user-1.png",
 *   overwrite: false, // refused if the blob already exists
 *   expiresIn: 300,
 * });
 * // the browser sends: fetch(upload.url, { method: upload.method, headers: upload.headers, body })
 * // …provided with Effect.provide(Azure.Storage.PresignUploadBlockBlobHttp)
 * ```
 *
 * @binding
 */
export interface PresignUploadBlockBlob extends Binding.Service<
  PresignUploadBlockBlob,
  "Azure.Storage.PresignUploadBlockBlob",
  (
    container: BlobContainer,
  ) => Effect.Effect<
    (
      request: PresignUploadBlockBlobRequest,
    ) => Effect.Effect<PresignedBlobRequest, PresignBlobError, RuntimeContext>
  >
> {}

export const PresignUploadBlockBlob = Binding.Service<PresignUploadBlockBlob>(
  "Azure.Storage.PresignUploadBlockBlob",
);
