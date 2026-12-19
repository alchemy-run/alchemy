import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import * as stream from "@distilled.cloud/bunny/stream";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { tinyMp4 } from "./video.ts";

export const Library = Bunny.Stream.VideoLibrary("StreamBindingsLibrary", {});

/** A second library, which the host's scoped key must not reach. */
export const OtherLibrary = Bunny.Stream.VideoLibrary("StreamBindingsOtherLibrary", {});

/** The env var the read bindings bind the library's read-only key under. */
const READ_KEY_ENV = "ALCHEMY_BUNNY_STREAM_StreamBindingsLibrary_READ_KEY";

const CAPTIONS = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhello\n";

/**
 * A Cloudflare Worker using the bunny.net Stream bindings: an external host,
 * so each binding's library key is bound into the Worker's env as a secret.
 * One route per behaviour; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 */
export default class StreamBindingsWorker extends Cloudflare.Worker<StreamBindingsWorker>()(
  "BunnyStreamBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const library = yield* Library;
    const reader = yield* Bunny.Stream.ReadLibrary(library);
    const writer = yield* Bunny.Stream.WriteLibrary(library);
    const videos = yield* Bunny.Stream.ReadWriteLibrary(library);
    const createVideo = yield* Bunny.Stream.CreateVideo(library);
    const uploadVideo = yield* Bunny.Stream.UploadVideo(library);
    const getVideo = yield* Bunny.Stream.GetVideo(library);
    const listVideos = yield* Bunny.Stream.ListVideos(library);
    const deleteVideo = yield* Bunny.Stream.DeleteVideo(library);
    const libraryId = yield* library.libraryId;
    const statistics = yield* Bunny.Stream.ReadStatistics(library);

    // Account-API reads with the host's scoped key and no injected library.
    const other = yield* OtherLibrary;
    const rawDrmStatistics = yield* Bunny.BunnyBindings.withCredentials(
      core.getVideoLibraryDrmStatistics,
    );
    const rawGetLibrary = yield* Bunny.BunnyBindings.withCredentials(core.getVideoLibrary);
    const otherLibraryId = yield* other.libraryId;

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catch((error) =>
          HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
        ),
        Effect.catchCause((cause) =>
          HttpServerResponse.json(
            { ok: false, tag: "Defect", error: Cause.pretty(cause) },
            { status: 500 },
          ),
        ),
      );

    const summary = (video: stream.VideoModel) => ({
      guid: video.guid,
      title: video.title,
      status: video.status,
      collectionId: video.collectionId,
    });

    const titles = <E>(listed: Stream.Stream<stream.VideoModel, E, RuntimeContext>) =>
      Effect.map(Stream.runCollect(listed), (all) => [...all].map((video) => video.title));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const id = url.searchParams.get("id") ?? "00000000-0000-0000-0000-000000000000";
        const title = url.searchParams.get("title") ?? "from-worker";
        const search = url.searchParams.get("search") ?? undefined;
        switch (url.pathname) {
          // --- ReadLibrary
          case "/read/get":
            return yield* respond(Effect.map(reader.getVideo(id), summary));
          case "/read/list":
            return yield* respond(titles(reader.listVideos({ search, itemsPerPage: 10 })));
          case "/read/playback":
            return yield* respond(
              Effect.gen(function* () {
                const play = yield* reader.getVideoPlayData(id);
                const heatmap = yield* reader.getVideoHeatmap(id);
                const statistics = yield* reader.getVideoStatistics({ videoGuid: id });
                const embed = yield* reader.getOEmbed(id, { maxWidth: 320 });
                return {
                  playTitle: play.video?.title,
                  heatmap: heatmap.heatmap,
                  days: Object.keys(statistics.viewsChart ?? {}).length,
                  embedHtml: embed.html,
                  embedWidth: embed.width,
                };
              }),
            );
          case "/read/collections":
            return yield* respond(
              Effect.gen(function* () {
                const all = yield* Stream.runCollect(reader.listCollections({ search }));
                const guid = [...all][0]?.guid;
                if (guid == null) return { names: [], one: undefined };
                const one = yield* reader.getCollection(guid);
                return { names: [...all].map((collection) => collection.name), one: one.name };
              }),
            );
          case "/read/collection":
            return yield* respond(
              Effect.map(reader.getCollection(id), (collection) => collection.name),
            );
          case "/read/create-with-bound-key":
            // The read binding's client can't write. Try with the credential
            // it bound, to prove the credential can't either.
            return yield* respond(
              Effect.gen(function* () {
                const runtime = yield* RuntimeContext;
                const apiKey = yield* runtime.get<Redacted.Redacted<string>>(READ_KEY_ENV);
                if (apiKey === undefined || !Redacted.isRedacted(apiKey)) {
                  return yield* Effect.die(new Error(`${READ_KEY_ENV} is not a bound secret`));
                }
                const boundLibraryId = yield* libraryId;
                const created = yield* stream
                  .createVideo({ libraryId: boundLibraryId, title })
                  .pipe(
                    Effect.provide(
                      Layer.mergeAll(
                        Layer.orDie(Bunny.credentials({ apiKey })),
                        FetchHttpClient.layer,
                      ),
                    ),
                  );
                return summary(created);
              }),
            );

          // --- WriteLibrary
          case "/write/create":
            return yield* respond(
              Effect.map(
                writer.createVideo({
                  title,
                  collectionId: url.searchParams.get("collection") ?? undefined,
                }),
                summary,
              ),
            );
          case "/write/upload":
            return yield* respond(writer.uploadVideo(id, tinyMp4()));
          case "/write/update":
            return yield* respond(
              Effect.map(writer.updateVideo(id, { title }), (updated) => updated.data?.title),
            );
          case "/write/caption":
            return yield* respond(
              Effect.gen(function* () {
                const added = yield* writer.addVideoCaption(id, "en", {
                  label: "English",
                  captionsFile: btoa(CAPTIONS),
                });
                return { valid: added.data?.valid };
              }),
            );
          case "/write/delete-caption":
            return yield* respond(writer.deleteVideoCaption(id, "en"));
          case "/write/thumbnail":
            return yield* respond(writer.setVideoThumbnail(id, { body: "not an image" }));
          case "/write/storage":
            return yield* respond(
              Effect.map(writer.getVideoStorageSize(id), (size) => size.success),
            );
          case "/write/delete":
            return yield* respond(writer.deleteVideo(id));
          case "/write/collection":
            return yield* respond(
              Effect.gen(function* () {
                const created = yield* writer.createCollection(title);
                if (created.guid == null) {
                  return yield* Effect.die(new Error("the created collection has no guid"));
                }
                yield* writer.updateCollection(created.guid, `${title} renamed`);
                return { guid: created.guid };
              }),
            );
          case "/write/delete-collection":
            return yield* respond(writer.deleteCollection(id));

          // --- ReadWriteLibrary
          case "/readwrite/roundtrip":
            return yield* respond(
              Effect.gen(function* () {
                const created = yield* videos.createVideo({ title });
                yield* videos.uploadVideo(created.guid, tinyMp4());
                const uploaded = yield* videos.getVideo(created.guid);
                const updated = yield* videos.updateVideo(created.guid, {
                  title: `${title} renamed`,
                });
                yield* videos.deleteVideo(created.guid);
                const after = yield* videos.getVideo(created.guid).pipe(
                  Effect.as("found"),
                  Effect.catchTag("VideoNotFound", () => Effect.succeed("gone")),
                );
                return {
                  guid: created.guid,
                  createdStatus: created.status,
                  uploadedStatus: uploaded.status,
                  updated: updated.success,
                  renamed: updated.data?.title,
                  after,
                };
              }),
            );
          case "/readwrite/list":
            return yield* respond(titles(videos.listVideos({ search })));

          // --- one service per operation
          case "/op/create":
            return yield* respond(Effect.map(createVideo({ title }), summary));
          case "/op/upload": {
            // The request body goes to bunny.net as it arrives, with its length.
            const contentLength = Number(request.headers["content-length"]);
            return yield* respond(
              uploadVideo({ videoId: id, body: request.stream, contentLength }),
            );
          }
          case "/op/get":
            return yield* respond(Effect.map(getVideo(id), summary));
          case "/op/list":
            return yield* respond(titles(listVideos({ search })));
          case "/op/delete":
            return yield* respond(deleteVideo(id));
          // --- ReadStatistics
          case "/statistics/drm":
            return yield* respond(
              statistics.getDrmStatistics({
                dateFrom: url.searchParams.get("from") ?? undefined,
                dateTo: url.searchParams.get("to") ?? undefined,
              }),
            );
          case "/statistics/transcribing":
            return yield* respond(statistics.getTranscribingStatistics());
          case "/other/statistics/drm":
            return yield* respond(Effect.flatMap(otherLibraryId, (id) => rawDrmStatistics({ id })));
          case "/library/read":
            // The bound library's settings and API keys: outside the key's permission.
            return yield* respond(
              Effect.flatMap(libraryId, (id) =>
                Effect.map(rawGetLibrary({ id }), (found) => ({ name: found.Name })),
              ),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.Stream.ReadLibraryHttp,
        Bunny.Stream.WriteLibraryHttp,
        Bunny.Stream.ReadWriteLibraryHttp,
        Bunny.Stream.CreateVideoHttp,
        Bunny.Stream.UploadVideoHttp,
        Bunny.Stream.GetVideoHttp,
        Bunny.Stream.ListVideosHttp,
        Bunny.Stream.DeleteVideoHttp,
        Bunny.Stream.ReadStatisticsHttp,
      ),
    ),
  ),
) {}
