import * as Layer from "effect/Layer";
import { BlobRoles } from "./BlobContainerHttp.ts";
import { makeBlobSasBinding } from "./internal/BlobSas.ts";
import { SignPutBlobUrl, type SignPutBlobUrlRequest } from "./SignPutBlobUrl.ts";

/**
 * Implementation of {@link SignPutBlobUrl}: a user delegation SAS signed with
 * a key the host's Entra identity requests (`Get User Delegation Key`).
 *
 * @layer
 * @provides Azure.Storage.SignPutBlobUrl
 */
export const SignPutBlobUrlHttp = Layer.effect(
  SignPutBlobUrl,
  makeBlobSasBinding({
    tag: "Azure.Storage.SignPutBlobUrl",
    method: "PUT",
    role: BlobRoles.Creator,
    headers: { "x-ms-blob-type": "BlockBlob" },
    parts: (request: SignPutBlobUrlRequest) => ({
      blob: request.blob,
      expiresIn: request.expiresIn,
      // `c` creates a blob only where none exists; `cw` may also replace one.
      permissions: request.overwrite === false ? "c" : "cw",
    }),
  }),
);
