import * as Layer from "effect/Layer";
import { makeSignedUrlBinding } from "./internal/SignedUrl.ts";
import { SignGetObjectUrl, type SignGetObjectUrlRequest } from "./SignGetObjectUrl.ts";

/**
 * HTTP implementation of {@link SignGetObjectUrl}: V4 signing where the
 * signature comes from IAM Credentials `signBlob` as the runtime's own
 * service account (read from the metadata server).
 *
 * @layer
 * @provides GCP.Storage.SignGetObjectUrl
 * @category Storage
 */
export const SignGetObjectUrlHttp = Layer.effect(
  SignGetObjectUrl,
  makeSignedUrlBinding({
    tag: "GCP.Storage.SignGetObjectUrl",
    method: "GET",
    role: "roles/storage.objectViewer",
    parts: (request: SignGetObjectUrlRequest) => ({
      object: request.object,
      expiresIn: request.expiresIn,
      query: {
        generation: request.generation,
        "response-content-type": request.contentType,
        "response-content-disposition": request.contentDisposition,
      },
      headers: {},
    }),
  }),
);
