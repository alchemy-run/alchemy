import * as images from "@distilled.cloud/cloudflare/images";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  ReadImagesMetadata,
  type ImageInfo,
  type ReadImagesMetadataClient,
} from "./ReadImagesMetadata.ts";

/** @internal */
export const toImageInfo = (image: {
  id?: string | null;
  filename?: string | null;
  uploaded?: string | null;
  variants?: ReadonlyArray<string> | null;
}): ImageInfo => ({
  id: image.id ?? "",
  filename: image.filename ?? undefined,
  uploaded: image.uploaded ?? "",
  variants: [...(image.variants ?? [])],
});

/** @internal */
export const makeReadImagesMetadataClient = ({
  authorize,
  accountId,
}: AccountAuth): ReadImagesMetadataClient => ({
  getImage: (imageId) =>
    authorize(
      Effect.gen(function* () {
        return toImageInfo(yield* images.getV1({ accountId: yield* accountId, imageId }));
      }).pipe(Effect.catchTag("ImageNotFound", () => Effect.succeed(undefined))),
    ),
  listImages: () =>
    authorize(
      Effect.gen(function* () {
        const listed = yield* images.listV1s({ accountId: yield* accountId });
        return (listed.images ?? []).map(toImageInfo);
      }),
    ),
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Images Metadata Read`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Images.ReadImagesMetadata
 * @product Images
 * @category Media
 */
export const ReadImagesMetadataHttp = Layer.effect(
  ReadImagesMetadata,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("Images", "Images Metadata Read");
    return Effect.fn(function* (options) {
      return makeReadImagesMetadataClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
