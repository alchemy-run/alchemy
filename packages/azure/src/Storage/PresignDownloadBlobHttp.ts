import * as Layer from "effect/Layer";
import { BlobRoles } from "./BlobContainerHttp.ts";
import { makeBlobSasBinding } from "./internal/BlobSas.ts";
import { PresignDownloadBlob, type PresignDownloadBlobRequest } from "./PresignDownloadBlob.ts";

/**
 * Implementation of {@link PresignDownloadBlob}: a user delegation SAS signed with
 * a key the host's Entra identity requests (`Get User Delegation Key`).
 *
 * @layer
 * @provides Azure.Storage.PresignDownloadBlob
 */
export const PresignDownloadBlobHttp = Layer.effect(
  PresignDownloadBlob,
  makeBlobSasBinding({
    tag: "Azure.Storage.PresignDownloadBlob",
    method: "GET",
    role: BlobRoles.Reader,
    headers: {},
    parts: (request: PresignDownloadBlobRequest) => ({
      blob: request.blob,
      expiresIn: request.expiresIn,
      permissions: "r",
      contentType: request.contentType,
      contentDisposition: request.contentDisposition,
    }),
  }),
);
