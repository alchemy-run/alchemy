import type * as stream from "@distilled.cloud/cloudflare/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type {
  ReadStreamMetadataClient,
  StreamTokenOptions,
  StreamVideoInfo,
} from "./ReadStreamMetadata.ts";

/** A one-time upload URL from {@link WriteStreamClient.createDirectUpload}. */
export interface StreamDirectUpload {
  /** The video the upload fills. */
  videoId: string;
  /** Where the end user's browser or app POSTs the file. No API key is needed. */
  uploadUrl: string;
}

/**
 * The account-level video operations `Stream Write` allows, with
 * {@link ReadStreamMetadataClient}'s reads.
 */
export interface WriteStreamClient extends ReadStreamMetadataClient {
  /**
   * Make a video an end user uploads straight to Stream, without the API
   * token, and the URL to upload it to.
   */
  createDirectUpload(options: {
    /** The longest video the URL accepts, in seconds. */
    maxDurationSeconds: number;
  }): Effect.Effect<
    StreamDirectUpload,
    stream.CreateDirectUploadError | SecretError,
    RuntimeContext
  >;
  /** Make a video that Stream copies from a public URL. */
  copyFromUrl(
    url: string,
  ): Effect.Effect<StreamVideoInfo, stream.CreateCopyError | SecretError, RuntimeContext>;
  /** Delete a video and its copies. Deleting a missing video succeeds. */
  deleteVideo(
    videoId: string,
  ): Effect.Effect<void, stream.DeleteStreamError | SecretError, RuntimeContext>;
}

/**
 * Upload and delete the account's Stream videos at runtime, from any host.
 * Grants the `Stream Write` permission group on the account and nothing more.
 * To manage videos inside a Worker, the native `Cloudflare.Stream.Stream`
 * binding needs no token.
 *
 * ### Let a user upload a video
 * **Example:** Hand the browser a one-time upload URL
 * ```typescript
 * Effect.gen(function* () {
 *   const videos = yield* Cloudflare.Stream.WriteStream();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const upload = yield* videos.createDirectUpload({ maxDurationSeconds: 600 });
 *       return yield* HttpServerResponse.json(upload);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Stream.WriteStreamHttp));
 * ```
 *
 * @binding
 * @product Stream
 * @category Media
 */
export interface WriteStream extends Binding.Service<
  WriteStream,
  "Cloudflare.Stream.WriteStream",
  (options?: StreamTokenOptions) => Effect.Effect<WriteStreamClient>
> {}

export const WriteStream = Binding.Service<WriteStream>("Cloudflare.Stream.WriteStream");
