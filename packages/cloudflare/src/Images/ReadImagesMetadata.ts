import type * as images from "@distilled.cloud/cloudflare/images";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** An image in Cloudflare Images, as the Images API describes it. */
export interface ImageInfo {
  /** The image's id. */
  id: string;
  /** The uploaded file's name, when it had one. */
  filename: string | undefined;
  /** When the image was uploaded, as an ISO 8601 timestamp. */
  uploaded: string;
  /** The image's delivery URLs, one per variant. */
  variants: string[];
}

/** Options shared by the account-level Images bindings. */
export interface ImagesTokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

/** The account-level image reads `Images Metadata Read` allows. */
export interface ReadImagesMetadataClient {
  /** Read an image by id; `undefined` when the account has none with that id. */
  getImage(
    imageId: string,
  ): Effect.Effect<ImageInfo | undefined, images.GetV1Error | SecretError, RuntimeContext>;
  /** List the account's images, up to 100. */
  listImages(): Effect.Effect<ImageInfo[], images.ListV1sError | SecretError, RuntimeContext>;
}

/**
 * Read the account's Cloudflare Images (ids, file names, delivery URLs) at
 * runtime. Grants the `Images Metadata Read` permission group on the account
 * and nothing more. Accounts without an Images subscription fail with
 * `ImagesAccessNotEnabled`.
 *
 * ### Find an image's delivery URLs
 * **Example:** Read an image from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const images = yield* Cloudflare.Images.ReadImagesMetadata();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const image = yield* images.getImage(imageId);
 *       return yield* HttpServerResponse.json(image?.variants ?? []);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Images.ReadImagesMetadataHttp));
 * ```
 *
 * @binding
 * @product Images
 * @category Media
 */
export interface ReadImagesMetadata extends Binding.Service<
  ReadImagesMetadata,
  "Cloudflare.Images.ReadImagesMetadata",
  (options?: ImagesTokenOptions) => Effect.Effect<ReadImagesMetadataClient>
> {}

export const ReadImagesMetadata = Binding.Service<ReadImagesMetadata>(
  "Cloudflare.Images.ReadImagesMetadata",
);
