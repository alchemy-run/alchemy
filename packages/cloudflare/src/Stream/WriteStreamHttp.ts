import * as stream from "@distilled.cloud/cloudflare/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadStreamMetadataClient, toStreamVideoInfo } from "./ReadStreamMetadataHttp.ts";
import { WriteStream } from "./WriteStream.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Stream Write`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Stream.WriteStream
 * @product Stream
 * @category Media
 */
export const WriteStreamHttp = Layer.effect(
  WriteStream,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("Stream", "Stream Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadStreamMetadataClient(auth),
        createDirectUpload: ({ maxDurationSeconds }) =>
          authorize(
            Effect.gen(function* () {
              const upload = yield* stream.createDirectUpload({
                accountId: yield* accountId,
                maxDurationSeconds,
              });
              return { videoId: upload.uid ?? "", uploadUrl: upload.uploadURL ?? "" };
            }),
          ),
        copyFromUrl: (url) =>
          authorize(
            Effect.gen(function* () {
              return toStreamVideoInfo(
                yield* stream.createCopy({ accountId: yield* accountId, url }),
              );
            }),
          ),
        deleteVideo: (videoId) =>
          authorize(
            Effect.gen(function* () {
              yield* stream.deleteStream({ accountId: yield* accountId, identifier: videoId });
            }).pipe(Effect.catchTag("StreamVideoNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
