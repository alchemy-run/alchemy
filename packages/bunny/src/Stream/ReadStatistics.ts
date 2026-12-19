import type {
  GetVideoLibraryDrmStatisticsError,
  GetVideoLibraryDrmStatisticsRequest,
  GetVideoLibraryTranscribingStatisticsError,
  GetVideoLibraryTranscribingStatisticsRequest,
  VideoLibraryDrmStatisticsModel,
  VideoLibraryTranscriptionStatisticsModel,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code read the billed usage of one bunny.net
 * Stream video library: DRM licenses issued and seconds of video
 * transcribed, as totals and per day.
 *
 * These are reads of the account API, which refuses a library's own keys.
 * So unlike the other Stream bindings, the host gets a scoped API key with
 * `VideoLibrary.Statistics` on the bound library and nothing else: the key
 * can't read the library's settings or its API keys. For views and watch
 * time, use `ReadLibrary`'s `getVideoStatistics`. Works on any host. Provide
 * {@link ReadStatisticsHttp} on the host.
 *
 * ### Reading usage
 * **Example:** Report transcription usage from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Library = Bunny.Stream.VideoLibrary("Library", {});
 *
 * export default class Usage extends Cloudflare.Worker<Usage>()(
 *   "Usage",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const library = yield* Library;
 *     const statistics = yield* Bunny.Stream.ReadStatistics(library);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const transcribed = yield* statistics.getTranscribingStatistics();
 *         return yield* HttpServerResponse.json({
 *           seconds: transcribed.TotalTranscriptionSeconds,
 *           perDay: transcribed.TranscriptionSecondsChart,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.ReadStatisticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** DRM licenses issued in one week
 * ```typescript
 * const drm = yield* statistics.getDrmStatistics({
 *   dateFrom: "2026-12-12",
 *   dateTo: "2026-12-19",
 * });
 * // drm.TotalLicensesIssued, drm.LicensesIssuedChart
 * ```
 *
 * @binding
 * @product Stream
 */
export interface ReadStatistics extends Binding.Service<
  ReadStatistics,
  "Bunny.Stream.ReadStatistics",
  (library: VideoLibrary) => Effect.Effect<ReadStatisticsClient>
> {}

export const ReadStatistics = Binding.Service<ReadStatistics>("Bunny.Stream.ReadStatistics");

/** Usage reads on the bound video library. */
export interface ReadStatisticsClient {
  /** DRM licenses issued over a date range (the last 14 days when omitted), per day. */
  getDrmStatistics(
    request?: Omit<GetVideoLibraryDrmStatisticsRequest, "id">,
  ): Effect.Effect<
    VideoLibraryDrmStatisticsModel,
    GetVideoLibraryDrmStatisticsError,
    RuntimeContext
  >;
  /** Seconds of video transcribed over a date range (the last 14 days when omitted), per day. */
  getTranscribingStatistics(
    request?: Omit<GetVideoLibraryTranscribingStatisticsRequest, "id">,
  ): Effect.Effect<
    VideoLibraryTranscriptionStatisticsModel,
    GetVideoLibraryTranscribingStatisticsError,
    RuntimeContext
  >;
}
