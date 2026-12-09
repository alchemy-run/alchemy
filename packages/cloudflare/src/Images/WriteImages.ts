import type * as images from "@distilled.cloud/cloudflare/images";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type {
  ImageInfo,
  ImagesTokenOptions,
  ReadImagesMetadataClient,
} from "./ReadImagesMetadata.ts";

/** A one-time upload URL from {@link WriteImagesClient.createDirectUpload}. */
export interface ImageDirectUpload {
  /** The image the upload fills. */
  imageId: string;
  /** Where the end user's browser or app POSTs the file. No API key is needed. */
  uploadUrl: string;
}

/**
 * The account-level image operations `Images Write` allows, with
 * {@link ReadImagesMetadataClient}'s reads.
 */
export interface WriteImagesClient extends ReadImagesMetadataClient {
  /** Make a draft image an end user uploads straight to Images, and its upload URL. */
  createDirectUpload(): Effect.Effect<
    ImageDirectUpload,
    images.CreateV2DirectUploadError | SecretError,
    RuntimeContext
  >;
  /** Upload an image that Images fetches from a public URL. */
  uploadFromUrl(
    url: string,
  ): Effect.Effect<ImageInfo, images.CreateV1Error | SecretError, RuntimeContext>;
  /** Delete an image and purge it from cache. Deleting a missing image succeeds. */
  deleteImage(
    imageId: string,
  ): Effect.Effect<void, images.DeleteV1Error | SecretError, RuntimeContext>;
}

/**
 * Upload and delete the account's Cloudflare Images at runtime, from any
 * host. Grants the `Images Write` permission group on the account and nothing
 * more. Accounts without an Images subscription fail with
 * `ImagesAccessNotEnabled`.
 *
 * ### Let a user upload an image
 * **Example:** Hand the browser a one-time upload URL
 * ```typescript
 * Effect.gen(function* () {
 *   const images = yield* Cloudflare.Images.WriteImages();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       return yield* HttpServerResponse.json(yield* images.createDirectUpload());
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Images.WriteImagesHttp));
 * ```
 *
 * @binding
 * @product Images
 * @category Media
 */
export interface WriteImages extends Binding.Service<
  WriteImages,
  "Cloudflare.Images.WriteImages",
  (options?: ImagesTokenOptions) => Effect.Effect<WriteImagesClient>
> {}

export const WriteImages = Binding.Service<WriteImages>("Cloudflare.Images.WriteImages");
