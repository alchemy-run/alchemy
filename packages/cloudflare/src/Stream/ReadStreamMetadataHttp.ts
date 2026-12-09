import * as stream from "@distilled.cloud/cloudflare/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  ReadStreamMetadata,
  type ReadStreamMetadataClient,
  type StreamVideoInfo,
} from "./ReadStreamMetadata.ts";

/** @internal */
export const toStreamVideoInfo = (video: {
  uid?: string | null;
  readyToStream?: boolean | null;
  status?: { state?: string | null } | null;
  created?: string | null;
}): StreamVideoInfo => ({
  id: video.uid ?? "",
  readyToStream: video.readyToStream ?? false,
  state: video.status?.state ?? undefined,
  created: video.created ?? "",
});

/** @internal */
export const makeReadStreamMetadataClient = ({
  authorize,
  accountId,
}: AccountAuth): ReadStreamMetadataClient => ({
  getVideo: (videoId) =>
    authorize(
      Effect.gen(function* () {
        return toStreamVideoInfo(
          yield* stream.getStream({ accountId: yield* accountId, identifier: videoId }),
        );
      }).pipe(Effect.catchTag("StreamVideoNotFound", () => Effect.succeed(undefined))),
    ),
  listVideos: () =>
    authorize(
      Effect.gen(function* () {
        const listed = yield* stream.listStreams({ accountId: yield* accountId });
        return listed.result.map(toStreamVideoInfo);
      }),
    ),
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Stream Metadata Read`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Stream.ReadStreamMetadata
 * @product Stream
 * @category Media
 */
export const ReadStreamMetadataHttp = Layer.effect(
  ReadStreamMetadata,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("Stream", "Stream Metadata Read");
    return Effect.fn(function* (options) {
      return makeReadStreamMetadataClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
