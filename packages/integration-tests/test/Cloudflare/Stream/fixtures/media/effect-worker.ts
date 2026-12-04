import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Effect-native Worker fixture for the Cloudflare Media Transformations
 * binding. It resizes the request body to 320 pixels wide and answers with the
 * transformed video, or with the `MediaError` code when the input can't be
 * transformed.
 */
export default class MediaEffectWorker extends Cloudflare.Worker<MediaEffectWorker>()(
  "MediaEffectWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const media = yield* Cloudflare.Stream.Media("MEDIA");

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const video = yield* media.input(request.stream);
        const result = yield* video.transform({ width: 320 }).output({ mode: "video" });
        const response = yield* result.response;
        return HttpServerResponse.raw(response.body, {
          headers: { "content-type": yield* result.contentType },
        });
      }).pipe(
        Effect.catchTag("MediaError", (error) =>
          HttpServerResponse.json({ error: error._tag, code: error.code }, { status: 422 }),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Stream.MediaBinding)),
) {}
