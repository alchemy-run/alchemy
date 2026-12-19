import * as Layer from "effect/Layer";
import { makeSignedUrlBinding } from "./internal/SignedUrl.ts";
import { SignPutObjectUrl, type SignPutObjectUrlRequest } from "./SignPutObjectUrl.ts";

/**
 * HTTP implementation of {@link SignPutObjectUrl}: V4 signing where the
 * signature comes from IAM Credentials `signBlob` as the runtime's own
 * service account (read from the metadata server).
 *
 * @layer
 * @provides GCP.Storage.SignPutObjectUrl
 * @category Storage
 */
export const SignPutObjectUrlHttp = Layer.effect(
  SignPutObjectUrl,
  makeSignedUrlBinding({
    tag: "GCP.Storage.SignPutObjectUrl",
    method: "PUT",
    role: "roles/storage.objectUser",
    parts: (request: SignPutObjectUrlRequest) => ({
      object: request.object,
      expiresIn: request.expiresIn,
      query: {},
      headers: {
        "content-type": request.contentType,
        "content-length":
          request.contentLength === undefined ? undefined : String(request.contentLength),
        "x-goog-if-generation-match": request.ifGenerationMatch,
        ...Object.fromEntries(
          Object.entries(request.metadata ?? {}).map(([key, value]) => [
            `x-goog-meta-${key.toLowerCase()}`,
            value,
          ]),
        ),
      },
    }),
  }),
);
