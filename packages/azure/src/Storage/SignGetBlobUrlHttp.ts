import * as Layer from "effect/Layer";
import { BlobRoles } from "./BlobContainerHttp.ts";
import { makeBlobSasBinding } from "./internal/BlobSas.ts";
import { SignGetBlobUrl, type SignGetBlobUrlRequest } from "./SignGetBlobUrl.ts";

/**
 * Implementation of {@link SignGetBlobUrl}: a user delegation SAS signed with
 * a key the host's Entra identity requests (`Get User Delegation Key`).
 *
 * @layer
 * @provides Azure.Storage.SignGetBlobUrl
 */
export const SignGetBlobUrlHttp = Layer.effect(
  SignGetBlobUrl,
  makeBlobSasBinding({
    tag: "Azure.Storage.SignGetBlobUrl",
    method: "GET",
    role: BlobRoles.Reader,
    headers: {},
    parts: (request: SignGetBlobUrlRequest) => ({
      blob: request.blob,
      expiresIn: request.expiresIn,
      permissions: "r",
      contentType: request.contentType,
      contentDisposition: request.contentDisposition,
    }),
  }),
);
