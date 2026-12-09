import type * as stream from "@distilled.cloud/cloudflare/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** A Stream video on the account, as the Stream API describes it. */
export interface StreamVideoInfo {
  /** The video's id. */
  id: string;
  /** Whether the video has finished processing and can be played. */
  readyToStream: boolean;
  /** Where the video is in processing, e.g. `pendingupload`, `inprogress` or `ready`. */
  state: string | undefined;
  /** When the video was made, as an ISO 8601 timestamp. */
  created: string;
}

/** Options shared by the account-level Stream bindings. */
export interface StreamTokenOptions {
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

/** The account-level video reads `Stream Metadata Read` allows. */
export interface ReadStreamMetadataClient {
  /** Read a video by id; `undefined` when the account has none with that id. */
  getVideo(
    videoId: string,
  ): Effect.Effect<
    StreamVideoInfo | undefined,
    stream.GetStreamError | SecretError,
    RuntimeContext
  >;
  /** List the account's videos, up to 1,000. */
  listVideos(): Effect.Effect<
    StreamVideoInfo[],
    stream.ListStreamsError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's Stream videos (ids, processing state) at runtime, never
 * their content. Grants the `Stream Metadata Read` permission group on the
 * account and nothing more. To manage videos inside a Worker, the native
 * `Cloudflare.Stream.Stream` binding needs no token.
 *
 * ### Check a video's state
 * **Example:** Read whether an upload is ready to play
 * ```typescript
 * Effect.gen(function* () {
 *   const videos = yield* Cloudflare.Stream.ReadStreamMetadata();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const video = yield* videos.getVideo(videoId);
 *       return yield* HttpServerResponse.json({ ready: video?.readyToStream ?? false });
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Stream.ReadStreamMetadataHttp));
 * ```
 *
 * @binding
 * @product Stream
 * @category Media
 */
export interface ReadStreamMetadata extends Binding.Service<
  ReadStreamMetadata,
  "Cloudflare.Stream.ReadStreamMetadata",
  (options?: StreamTokenOptions) => Effect.Effect<ReadStreamMetadataClient>
> {}

export const ReadStreamMetadata = Binding.Service<ReadStreamMetadata>(
  "Cloudflare.Stream.ReadStreamMetadata",
);
