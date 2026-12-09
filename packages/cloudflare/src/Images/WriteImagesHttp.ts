import * as images from "@distilled.cloud/cloudflare/images";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadImagesMetadataClient, toImageInfo } from "./ReadImagesMetadataHttp.ts";
import { WriteImages } from "./WriteImages.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Images Write`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Images.WriteImages
 * @product Images
 * @category Media
 */
export const WriteImagesHttp = Layer.effect(
  WriteImages,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("Images", "Images Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadImagesMetadataClient(auth),
        createDirectUpload: () =>
          authorize(
            Effect.gen(function* () {
              const upload = yield* images.createV2DirectUpload({ accountId: yield* accountId });
              return { imageId: upload.id ?? "", uploadUrl: upload.uploadURL ?? "" };
            }),
          ),
        uploadFromUrl: (url) =>
          authorize(
            Effect.gen(function* () {
              return toImageInfo(yield* images.createV1({ accountId: yield* accountId, url }));
            }),
          ),
        deleteImage: (imageId) =>
          authorize(
            Effect.gen(function* () {
              yield* images.deleteV1({ accountId: yield* accountId, imageId });
            }).pipe(Effect.catchTag("ImageNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
