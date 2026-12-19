import * as Layer from "effect/Layer";
import { BlobRoles } from "./BlobContainerHttp.ts";
import { makeBlobSasBinding } from "./internal/BlobSas.ts";
import {
  PresignUploadBlockBlob,
  type PresignUploadBlockBlobRequest,
} from "./PresignUploadBlockBlob.ts";

/**
 * Implementation of {@link PresignUploadBlockBlob}: a user delegation SAS signed with
 * a key the host's Entra identity requests (`Get User Delegation Key`).
 *
 * @layer
 * @provides Azure.Storage.PresignUploadBlockBlob
 */
export const PresignUploadBlockBlobHttp = Layer.effect(
  PresignUploadBlockBlob,
  makeBlobSasBinding({
    tag: "Azure.Storage.PresignUploadBlockBlob",
    method: "PUT",
    role: BlobRoles.Creator,
    headers: { "x-ms-blob-type": "BlockBlob" },
    parts: (request: PresignUploadBlockBlobRequest) => ({
      blob: request.blob,
      expiresIn: request.expiresIn,
      // `c` creates a blob only where none exists; `cw` may also replace one.
      permissions: request.overwrite === false ? "c" : "cw",
    }),
  }),
);
