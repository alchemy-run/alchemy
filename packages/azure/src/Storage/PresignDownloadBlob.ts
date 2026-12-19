import type * as blob from "@distilled.cloud/azure/storage-blob";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { BlobContainer } from "./BlobContainer.ts";
import type { DownloadBlob } from "./DownloadBlob.ts";

export interface PresignDownloadBlobRequest {
  /** Blob name (key) to mint a signed download URL for. */
  blob: string;
  /**
   * Seconds the URL stays valid (at most 604800, seven days).
   * @default 900
   */
  expiresIn?: number;
  /** Override the `Content-Type` Azure Storage responds with. */
  contentType?: string;
  /**
   * Override the `Content-Disposition` Azure Storage responds with, e.g.
   * `attachment; filename="report.pdf"` to download rather than display.
   */
  contentDisposition?: string;
}

/** A request signed by a blob SAS binding. */
export interface PresignedBlobRequest {
  /** HTTP method the URL authorizes. */
  readonly method: "GET" | "PUT";
  /** The blob URL with its user delegation SAS. */
  readonly url: string;
  /** Headers the request must be sent with. */
  readonly headers: Record<string, string>;
}

/** The SAS could not be signed with the user delegation key. */
export class PresignBlobFailed extends Data.TaggedError("Azure.Storage.PresignBlobFailed")<{
  message: string;
  cause?: unknown;
}> {}

export type PresignBlobError = PresignBlobFailed | blob.GetServiceUserDelegationKeyError;

/**
 * Presign {@link DownloadBlob}: mint download (GET) URLs for blobs in a
 * {@link BlobContainer}, so a browser can fetch a private blob without Azure
 * credentials. A SAS signs the blob and the response overrides, not request
 * headers, so the request takes those fields only.
 *
 * The URL carries a user delegation SAS: the host's own Entra identity
 * requests a delegation key from the Blob service and signs the SAS with it,
 * so no account key is read or stored. The binding assigns **Storage Blob
 * Data Reader** on the bound container (a SAS grants at most what its signer
 * may do) and a custom role with
 * `blobServices/generateUserDelegationKey/action` on the account. See
 * [user delegation SAS](https://learn.microsoft.com/rest/api/storageservices/create-user-delegation-sas).
 *
 * ### Presigning Download URLs
 * **Example:** Mint a presigned GET URL
 * ```typescript
 * const presignDownloadBlob = yield* Azure.Storage.PresignDownloadBlob(files);
 * const { url } = yield* presignDownloadBlob({ blob: "reports/2026.pdf" });
 * // hand `url` to a browser — it downloads the blob without credentials
 * // …provided with Effect.provide(Azure.Storage.PresignDownloadBlobHttp)
 * ```
 *
 * **Example:** Custom expiry, served as an attachment
 * ```typescript
 * const { url } = yield* presignDownloadBlob({
 *   blob: "reports/2026.pdf",
 *   expiresIn: 3600,
 *   contentType: "application/pdf",
 *   contentDisposition: 'attachment; filename="report.pdf"',
 * });
 * ```
 *
 * @binding
 */
export interface PresignDownloadBlob extends Binding.Service<
  PresignDownloadBlob,
  "Azure.Storage.PresignDownloadBlob",
  (
    container: BlobContainer,
  ) => Effect.Effect<
    (
      request: PresignDownloadBlobRequest,
    ) => Effect.Effect<PresignedBlobRequest, PresignBlobError, RuntimeContext>
  >
> {}

export const PresignDownloadBlob = Binding.Service<PresignDownloadBlob>(
  "Azure.Storage.PresignDownloadBlob",
);
