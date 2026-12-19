import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { makeScopedKeyBinding } from "../internal/ScopedKeyBinding.ts";
import { ReadStatistics } from "./ReadStatistics.ts";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Runtime layer for {@link ReadStatistics} over
 * `GET /videolibrary/{id}/drm/statistics` and `/transcribing/statistics`.
 * The host's scoped API key holds `VideoLibrary.Statistics` on the bound
 * library.
 *
 * @layer
 * @provides Bunny.Stream.ReadStatistics
 * @product Stream
 */
export const ReadStatisticsHttp = Layer.effect(
  ReadStatistics,
  makeScopedKeyBinding({
    operations: Effect.all({
      drm: BunnyBindings.withCredentials(core.getVideoLibraryDrmStatistics),
      transcribing: BunnyBindings.withCredentials(core.getVideoLibraryTranscribingStatistics),
    }),
    id: (library: VideoLibrary) => library.libraryId,
    grant: (library) => ({
      permissions: ["VideoLibrary.Statistics"],
      resources: { videolibrary: [library.libraryId] },
    }),
    bind: (bind, library) => bind`Bunny.Stream.ReadStatistics(${library})`,
    makeClient: (operations, libraryId) => ({
      getDrmStatistics: (request) =>
        Effect.flatMap(libraryId, (id) => operations.drm({ ...request, id })),
      getTranscribingStatistics: (request) =>
        Effect.flatMap(libraryId, (id) => operations.transcribing({ ...request, id })),
    }),
  }),
);
