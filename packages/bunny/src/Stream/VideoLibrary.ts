import * as core from "@distilled.cloud/bunny/core";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a video library without the members every library has. */
export class VideoLibraryUnexpectedResponse extends Data.TaggedError(
  "VideoLibraryUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/** A resolution bunny.net Stream can encode a video to. */
export type VideoResolution = "240p" | "360p" | "480p" | "720p" | "1080p" | "1440p" | "2160p";

/** Position and size of the watermark over the video, each in percent of the frame. */
export interface VideoLibraryWatermark {
  /**
   * Offset from the left edge, in percent.
   * @default 0
   */
  left?: number;
  /**
   * Offset from the top edge, in percent.
   * @default 0
   */
  top?: number;
  /**
   * Width of the watermark, in percent.
   * @default 0
   */
  width?: number;
  /**
   * Height of the watermark, in percent.
   * @default 0
   */
  height?: number;
}

/** Automatic transcription of the audio of every uploaded video. Billed per minute transcribed. */
export interface VideoLibraryTranscription {
  /**
   * ISO 639-1 codes of the languages captions are generated in.
   * @default []
   */
  languages?: string[];
  /**
   * Generate a title from the transcript.
   * @default false
   */
  generateTitle?: boolean;
  /**
   * Generate a description from the transcript.
   * @default false
   */
  generateDescription?: boolean;
  /**
   * Generate chapters from the transcript.
   * @default false
   */
  generateChapters?: boolean;
  /**
   * Generate moments from the transcript.
   * @default false
   */
  generateMoments?: boolean;
}

/** Countries that may or may not play the library's videos, as ISO 3166-1 alpha-2 codes. */
export interface VideoLibraryGeoBlocking {
  /**
   * The only countries allowed to play. Empty allows every country not blocked.
   * @default []
   */
  allowedCountries?: string[];
  /**
   * Countries refused playback.
   * @default []
   */
  blockedCountries?: string[];
}

export interface VideoLibraryProps {
  /**
   * Name of the video library, unique in the account. If omitted, a unique
   * name is generated. Renamed in place.
   */
  name?: string;
  /**
   * Codes of the storage regions the library's videos are replicated to
   * (`UK`, `SE`, `NY`, `LA`, `SG`, `SYD`, `BR`, `JH`).
   *
   * bunny.net only takes them when the library is created: changing them
   * replaces the library, and its videos are deleted with it.
   * @default []
   */
  replicationRegions?: string[];
  /**
   * Resolutions every video is encoded to. At least one.
   * @default ["240p", "360p", "480p", "720p", "1080p"]
   */
  enabledResolutions?: VideoResolution[];
  /**
   * Encoding tier. `premium` is billed per minute encoded and adds the
   * `vp9`, `hevc` and `av1` codecs and just-in-time encoding.
   * @default "free"
   */
  encodingTier?: "free" | "premium";
  /**
   * Codecs every video is encoded with. The free tier only has `x264`.
   * @default ["x264"]
   */
  outputCodecs?: string[];
  /**
   * Encode a rendition when it is first played instead of at upload.
   * Premium encoding only.
   * @default false
   */
  jitEncoding?: boolean;
  /**
   * Keep the uploaded original after encoding.
   * @default true
   */
  keepOriginalFiles?: boolean;
  /**
   * Also produce MP4 files, for players that can't play HLS.
   * @default true
   */
  mp4Fallback?: boolean;
  /**
   * Transcribe every uploaded video. Leave unset to turn transcription off.
   */
  transcription?: VideoLibraryTranscription;
  /**
   * Allow playing a video at its direct play URL, outside an embed.
   * @default true
   */
  directPlay?: boolean;
  /**
   * Hostnames allowed to embed and request the videos, e.g. `example.com`
   * or `*.example.com`. Empty allows every referrer not blocked.
   * @default []
   */
  allowedReferrers?: string[];
  /**
   * Hostnames refused when they embed or request the videos.
   * @default []
   */
  blockedReferrers?: string[];
  /**
   * Refuse requests that carry no `Referer` header.
   * @default true
   */
  blockNoneReferrer?: boolean;
  /**
   * Require a signed token on the library's CDN URLs (playlists, segments,
   * thumbnails).
   * @default false
   */
  tokenAuthentication?: boolean;
  /**
   * Bind a CDN token to the IP address it was signed for. Needs
   * `tokenAuthentication`.
   * @default false
   */
  tokenIpVerification?: boolean;
  /**
   * Require a signed token on the embedded player's URL.
   * @default false
   */
  playerTokenAuthentication?: boolean;
  /**
   * Encrypt playback with MediaCage Basic DRM.
   * @default false
   */
  drm?: boolean;
  /**
   * Restrict playback by country. Leave unset to turn geo-blocking off.
   */
  geoBlocking?: VideoLibraryGeoBlocking;
  /**
   * URL bunny.net posts video status changes to, signed with
   * `webhookSigningSecret`.
   */
  webhookUrl?: string;
  /**
   * Position and size of the library's watermark image. The image itself is
   * uploaded in the dashboard.
   */
  watermark?: VideoLibraryWatermark;
  /**
   * Main color of the player, as a CSS hex color.
   * @default "#ff7755"
   */
  playerKeyColor?: string;
  /**
   * Language code of the player's interface.
   * @default "en"
   */
  uiLanguage?: string;
  /**
   * Controls the player shows: `play-large`, `play`, `progress`,
   * `current-time`, `duration`, `mute`, `volume`, `captions`, `settings`,
   * `pip`, `airplay`, `fullscreen`, `rewind`, `fast-forward`, `chromecast`.
   * An empty list hides every control.
   * @default ["play-large", "play", "progress", "current-time", "mute", "volume", "captions", "settings", "airplay", "pip", "fullscreen"]
   */
  controls?: string[];
  /**
   * Playback speeds the player offers.
   * @default [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 4]
   */
  playbackSpeeds?: number[];
  /**
   * HTML added to the `<head>` of the embedded player.
   */
  customHtml?: string;
  /**
   * VAST tag URL the player loads ads from.
   */
  vastTagUrl?: string;
  /**
   * Show the watch heatmap over the player's progress bar.
   * @default false
   */
  showHeatmap?: boolean;
  /**
   * Resume a video where the viewer left it.
   * @default false
   */
  rememberPlayerPosition?: boolean;
  /**
   * Font size of captions, in pixels.
   * @default 20
   */
  captionsFontSize?: number;
  /**
   * Font color of captions, as a CSS color.
   * @default "#fff"
   */
  captionsFontColor?: string;
  /**
   * Background color of captions, as a CSS color.
   * @default "#000"
   */
  captionsBackground?: string;
  /**
   * Font family of captions and the player.
   * @default "Rubik"
   */
  fontFamily?: string;
}

export interface VideoLibraryAttributes {
  /** Numeric id of the video library. */
  libraryId: number;
  /** Name of the video library. */
  name: string;
  /** Codes of the storage regions the library replicates to. */
  replicationRegions: string[];
  /** The library's API key, with read and write access to its videos. */
  apiKey: Redacted.Redacted<string>;
  /** The library's read-only API key. */
  readOnlyApiKey: Redacted.Redacted<string>;
  /** Secret that signs the library's webhook requests. */
  webhookSigningSecret: Redacted.Redacted<string>;
  /** Id of the pull zone bunny.net created to serve the library. */
  pullZoneId: number;
  /** Hostname of that pull zone, e.g. `vz-90fa7cd0-0c6.b-cdn.net`. */
  cdnHostname: string;
  /** Id of the storage zone bunny.net created to hold the library's files. */
  storageZoneId: number;
}

/**
 * Props for {@link VideoLibrary.lookup}: find a video library this stack
 * doesn't manage by its name.
 */
export interface VideoLibraryLookup {
  /** Name of the video library. */
  name: string;
}

export type VideoLibrary = Resource<
  "Bunny.Stream.VideoLibrary",
  VideoLibraryProps,
  VideoLibraryAttributes,
  never,
  Providers,
  VideoLibraryLookup
>;

/**
 * A bunny.net Stream video library: the container videos are uploaded to,
 * with its encoding, player and security settings. bunny.net creates a pull
 * zone and a storage zone for each library and deletes them with it.
 *
 * bunny.net has no tags or labels. Alchemy recognises a library as its own
 * by the generated name; a library found under a `name` you chose, with no
 * prior state, is treated as someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * Changing `replicationRegions` replaces the library: its videos, its pull
 * zone and its storage zone are deleted with it, and the new library has a
 * new id, API key and CDN hostname.
 * :::
 * @see https://docs.bunny.net/docs/stream
 *
 * ### Creating a video library
 * **Example:** Library with the default settings
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {});
 * ```
 *
 * **Example:** Replicated library that encodes up to 4K
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {
 *   replicationRegions: ["NY", "SG"],
 *   enabledResolutions: ["360p", "720p", "1080p", "2160p"],
 * });
 * ```
 *
 * ### Restricting playback
 * **Example:** Only your site may embed, and URLs need a signed token
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {
 *   allowedReferrers: ["example.com", "*.example.com"],
 *   directPlay: false,
 *   tokenAuthentication: true,
 *   playerTokenAuthentication: true,
 * });
 * ```
 *
 * **Example:** DRM and geo-blocking
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {
 *   drm: true,
 *   geoBlocking: { allowedCountries: ["US", "CA"] },
 * });
 * ```
 *
 * ### Customizing the player
 * **Example:** Brand color, fewer controls and a watermark position
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {
 *   playerKeyColor: "#1e90ff",
 *   controls: ["play", "progress", "volume", "fullscreen"],
 *   playbackSpeeds: [1, 1.5, 2],
 *   watermark: { left: 85, top: 5, width: 10, height: 10 },
 * });
 * ```
 *
 * ### Transcription and webhooks
 * **Example:** Caption every video and get notified when it is encoded
 * ```typescript
 * const videos = yield* Bunny.Stream.VideoLibrary("Videos", {
 *   transcription: { languages: ["en", "de"], generateChapters: true },
 *   webhookUrl: "https://example.com/hooks/bunny-stream",
 * });
 * // verify webhook requests with videos.webhookSigningSecret
 * ```
 *
 * ### Looking up an existing video library
 * `VideoLibrary.lookup` references a library Alchemy doesn't manage. It is
 * read during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Reference a library created in the dashboard
 * ```typescript
 * const videos = Bunny.Stream.VideoLibrary.lookup({ name: "marketing" });
 * ```
 *
 * ### Reading videos at runtime
 * Bind the library on a Worker, a Function or an Edge Script to work with
 * its videos there. A read binding gives the host the library's read-only
 * API key, a write binding its API key; neither is an account key.
 *
 * **Example:** List the library's videos
 * ```typescript
 * // init
 * const videos = yield* Bunny.Stream.ReadLibrary(Videos);
 * // runtime
 * const all = yield* Stream.runCollect(videos.listVideos({ orderBy: "date" }));
 * const video = yield* videos.getVideo(all[0].guid);
 * const play = yield* videos.getVideoPlayData(video.guid);
 * // provide Bunny.Stream.ReadLibraryHttp on the host
 * ```
 *
 * ### Uploading videos at runtime
 * **Example:** Create a video, upload its file and rename it
 * ```typescript
 * // init
 * const videos = yield* Bunny.Stream.ReadWriteLibrary(Videos);
 * // runtime
 * const created = yield* videos.createVideo({ title: "Launch trailer" });
 * yield* videos.uploadVideo(created.guid, file);
 * yield* videos.updateVideo(created.guid, { title: "Launch trailer (final)" });
 * const video = yield* videos.getVideo(created.guid);
 * // provide Bunny.Stream.ReadWriteLibraryHttp on the host
 * ```
 *
 * **Example:** Bind one operation
 * ```typescript
 * // init: this client can only delete videos
 * const deleteVideo = yield* Bunny.Stream.DeleteVideo(Videos);
 * // runtime
 * yield* deleteVideo(videoId);
 * // provide Bunny.Stream.DeleteVideoHttp on the host
 * ```
 *
 * @resource
 * @product Stream
 */
export const VideoLibrary = Resource<VideoLibrary>("Bunny.Stream.VideoLibrary");

const libraryName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 64, delimiter: "-" });

// bunny.net answers `[""]` for a library without replication regions.
const codes = (values: ReadonlyArray<string> | null | undefined) =>
  (values ?? [])
    .filter((value) => value !== "")
    .map((value) => value.toUpperCase())
    .sort();

const sorted = (values: ReadonlyArray<string> | null | undefined) => [...(values ?? [])].sort();

/** The settings `updateVideoLibrary` syncs: its request without the id. */
type Settings = Omit<core.UpdateVideoLibraryRequest, "id">;

/**
 * What the props ask for, as an update body with every managed member set.
 * The defaults are what bunny.net gives a new library (observed 2026-12-19).
 * A string is cleared with `""`: bunny.net reads `null` as "leave it".
 */
const desiredSettings = (name: string, props: VideoLibraryProps): Settings => ({
  Name: name,
  EnabledResolutions: (props.enabledResolutions ?? ["240p", "360p", "480p", "720p", "1080p"]).join(
    ",",
  ),
  EncodingTier: props.encodingTier === "premium" ? 1 : 0,
  OutputCodecs: (props.outputCodecs ?? ["x264"]).join(","),
  JitEncodingEnabled: props.jitEncoding ?? false,
  KeepOriginalFiles: props.keepOriginalFiles ?? true,
  EnableMP4Fallback: props.mp4Fallback ?? true,
  EnableTranscribing: props.transcription !== undefined,
  TranscribingCaptionLanguages: sorted(props.transcription?.languages),
  EnableTranscribingTitleGeneration: props.transcription?.generateTitle ?? false,
  EnableTranscribingDescriptionGeneration: props.transcription?.generateDescription ?? false,
  EnableTranscribingChaptersGeneration: props.transcription?.generateChapters ?? false,
  EnableTranscribingMomentsGeneration: props.transcription?.generateMoments ?? false,
  AllowDirectPlay: props.directPlay ?? true,
  BlockNoneReferrer: props.blockNoneReferrer ?? true,
  EnableTokenAuthentication: props.tokenAuthentication ?? false,
  EnableTokenIPVerification: props.tokenIpVerification ?? false,
  PlayerTokenAuthenticationEnabled: props.playerTokenAuthentication ?? false,
  EnableDRM: props.drm ?? false,
  GeoBlocking: {
    Enabled: props.geoBlocking !== undefined,
    AllowedCountries: codes(props.geoBlocking?.allowedCountries),
    BlockedCountries: codes(props.geoBlocking?.blockedCountries),
  },
  WebhookUrl: props.webhookUrl ?? "",
  WatermarkPositionLeft: props.watermark?.left ?? 0,
  WatermarkPositionTop: props.watermark?.top ?? 0,
  WatermarkWidth: props.watermark?.width ?? 0,
  WatermarkHeight: props.watermark?.height ?? 0,
  PlayerKeyColor: props.playerKeyColor ?? "#ff7755",
  UILanguage: props.uiLanguage ?? "en",
  Controls: (
    props.controls ?? [
      "play-large",
      "play",
      "progress",
      "current-time",
      "mute",
      "volume",
      "captions",
      "settings",
      "airplay",
      "pip",
      "fullscreen",
    ]
  ).join(","),
  PlaybackSpeeds: (props.playbackSpeeds ?? [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 4]).join(","),
  CustomHTML: props.customHtml ?? "",
  VastTagUrl: props.vastTagUrl ?? "",
  ShowHeatmap: props.showHeatmap ?? false,
  RememberPlayerPosition: props.rememberPlayerPosition ?? false,
  CaptionsFontSize: props.captionsFontSize ?? 20,
  CaptionsFontColor: props.captionsFontColor ?? "#fff",
  CaptionsBackground: props.captionsBackground ?? "#000",
  FontFamily: props.fontFamily ?? "Rubik",
});

/**
 * What the library has now, in the shape of {@link desiredSettings}. The two
 * CDN token settings live on the library's pull zone.
 */
const observedSettings = (
  library: core.VideoLibraryModel,
  pullZone: core.PullZoneModel,
): Settings => ({
  Name: library.Name ?? "",
  EnabledResolutions: library.EnabledResolutions ?? "",
  EncodingTier: library.EncodingTier ?? 0,
  OutputCodecs: library.OutputCodecs ?? "",
  JitEncodingEnabled: library.JitEncodingEnabled ?? false,
  KeepOriginalFiles: library.KeepOriginalFiles ?? false,
  EnableMP4Fallback: library.EnableMP4Fallback ?? false,
  EnableTranscribing: library.EnableTranscribing ?? false,
  TranscribingCaptionLanguages: sorted(library.TranscribingCaptionLanguages),
  EnableTranscribingTitleGeneration: library.EnableTranscribingTitleGeneration ?? false,
  EnableTranscribingDescriptionGeneration: library.EnableTranscribingDescriptionGeneration ?? false,
  EnableTranscribingChaptersGeneration: library.EnableTranscribingChaptersGeneration ?? false,
  EnableTranscribingMomentsGeneration: library.EnableTranscribingMomentsGeneration ?? false,
  AllowDirectPlay: library.AllowDirectPlay ?? false,
  BlockNoneReferrer: library.BlockNoneReferrer ?? false,
  EnableTokenAuthentication: pullZone.ZoneSecurityEnabled ?? false,
  EnableTokenIPVerification: pullZone.ZoneSecurityIncludeHashRemoteIP ?? false,
  PlayerTokenAuthenticationEnabled: library.PlayerTokenAuthenticationEnabled ?? false,
  EnableDRM: library.EnableDRM ?? false,
  GeoBlocking: {
    Enabled: library.GeoBlocking?.Enabled ?? false,
    AllowedCountries: codes(library.GeoBlocking?.AllowedCountries),
    BlockedCountries: codes(library.GeoBlocking?.BlockedCountries),
  },
  WebhookUrl: library.WebhookUrl ?? "",
  WatermarkPositionLeft: library.WatermarkPositionLeft ?? 0,
  WatermarkPositionTop: library.WatermarkPositionTop ?? 0,
  WatermarkWidth: library.WatermarkWidth ?? 0,
  WatermarkHeight: library.WatermarkHeight ?? 0,
  PlayerKeyColor: library.PlayerKeyColor ?? "",
  UILanguage: library.UILanguage ?? "",
  Controls: library.Controls ?? "",
  PlaybackSpeeds: library.PlaybackSpeeds ?? "",
  CustomHTML: library.CustomHTML ?? "",
  VastTagUrl: library.VastTagUrl ?? "",
  ShowHeatmap: library.ShowHeatmap ?? false,
  RememberPlayerPosition: library.RememberPlayerPosition ?? false,
  CaptionsFontSize: library.CaptionsFontSize ?? 0,
  CaptionsFontColor: library.CaptionsFontColor ?? "",
  CaptionsBackground: library.CaptionsBackground ?? "",
  FontFamily: library.FontFamily ?? "",
});

/** The members of `desired` that differ from `observed`. */
const changedSettings = (desired: Settings, observed: Settings): Settings => {
  const delta: Settings = {};
  const assign = <K extends keyof Settings>(key: K) => {
    if (JSON.stringify(desired[key]) !== JSON.stringify(observed[key])) delta[key] = desired[key];
  };
  for (const key of Object.keys(desired) as Array<keyof Settings>) assign(key);
  return delta;
};

export const VideoLibraryProvider = () =>
  Provider.effect(
    VideoLibrary,
    Effect.gen(function* () {
      const add = yield* core.addVideoLibrary;
      const get = yield* core.getVideoLibrary;
      const update = yield* core.updateVideoLibrary;
      const del = yield* core.deleteVideoLibrary;
      const list = yield* core.listVideoLibraries;
      const getPullZone = yield* core.getPullZone;
      const addAllowedReferrer = yield* core.addVideoLibraryAllowedReferrer;
      const removeAllowedReferrer = yield* core.removeVideoLibraryAllowedReferrer;
      const addBlockedReferrer = yield* core.addVideoLibraryBlockedReferrer;
      const removeBlockedReferrer = yield* core.removeVideoLibraryBlockedReferrer;

      /** A library that is there, with the members every library has. */
      const complete = Effect.fn(function* (library: core.VideoLibraryModel) {
        if (
          library.Id === undefined ||
          !library.Name ||
          library.PullZoneId === undefined ||
          library.StorageZoneId === undefined ||
          !library.ApiKey ||
          !library.ReadOnlyApiKey ||
          !library.WebhookSigningSecret
        ) {
          return yield* new VideoLibraryUnexpectedResponse({
            message: `bunny.net video library "${library.Name ?? library.Id}" is missing its id, name, pull zone, storage zone or keys`,
          });
        }
        const pullZone = yield* getPullZone({ id: library.PullZoneId });
        const hostnames = pullZone.Hostnames ?? [];
        const hostname = (hostnames.find((host) => host.IsSystemHostname) ?? hostnames[0])?.Value;
        if (!hostname) {
          return yield* new VideoLibraryUnexpectedResponse({
            message: `the pull zone of bunny.net video library "${library.Name}" has no hostname`,
          });
        }
        const attrs: VideoLibraryAttributes = {
          libraryId: library.Id,
          name: library.Name,
          replicationRegions: codes(library.ReplicationRegions),
          apiKey: library.ApiKey,
          readOnlyApiKey: library.ReadOnlyApiKey,
          webhookSigningSecret: library.WebhookSigningSecret,
          pullZoneId: library.PullZoneId,
          cdnHostname: hostname,
          storageZoneId: library.StorageZoneId,
        };
        return { library, pullZone, attrs };
      });

      // The list's `search` matches substrings, so filter to the exact name.
      const findByName = (name: string) =>
        list.items({ page: 1, perPage: 1000, search: name }).pipe(
          Stream.filter((library) => library.Name === name),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const observe = Effect.fn(function* (libraryId: number | undefined, name: string) {
        if (libraryId !== undefined) {
          const library = yield* get({ id: libraryId }).pipe(
            Effect.catchTag("VideoLibraryNotFound", () => Effect.undefined),
          );
          if (library) return library;
        }
        return yield* findByName(name);
      });

      return {
        stables: ["libraryId", "pullZoneId", "cdnHostname", "storageZoneId", "replicationRegions"],

        list: () =>
          list.items({ page: 1, perPage: 1000 }).pipe(
            Stream.filter((library) => looksAlchemyNamed(library.Name)),
            Stream.mapEffect((library) => Effect.map(complete(library), (found) => found.attrs)),
            Stream.runCollect,
            Effect.map((libraries) => [...libraries]),
          ),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          // bunny.net only takes replication regions at creation.
          const regions = codes(news.replicationRegions);
          if (regions.join(",") !== output.replicationRegions.join(",")) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* libraryName(id, olds?.name));
          const library = yield* observe(output?.libraryId, name);
          if (!library) return undefined;
          const { attrs } = yield* complete(library);
          // bunny.net has no tags: a library found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = yield* libraryName(id, news.name);

          // Observe, then ensure. A library renamed in a deploy that failed
          // before it was saved still answers to its id. `VideoLibraryNameTaken`
          // after a miss is a race with a peer reconcile; read it back.
          const observed = yield* observe(output?.libraryId, name);
          const ensured =
            observed ??
            (yield* add({
              Name: name,
              ReplicationRegions: codes(news.replicationRegions),
            }).pipe(Effect.catchTag("VideoLibraryNameTaken", () => findByName(name))));
          if (!ensured) {
            return yield* new VideoLibraryUnexpectedResponse({
              message: `bunny.net video library "${name}" is taken, but this account can't see it`,
            });
          }
          const { library, pullZone, attrs } = yield* complete(ensured);

          // Sync the settings: send only what differs from the library.
          const delta = changedSettings(
            desiredSettings(name, news),
            observedSettings(library, pullZone),
          );
          const settingsChanged = Object.keys(delta).length > 0;
          if (settingsChanged) yield* update({ id: attrs.libraryId, ...delta });

          // Sync the referrer lists. The update body ignores them; each
          // hostname is added or removed on its own, and both are idempotent.
          const allowed = news.allowedReferrers ?? [];
          const blocked = news.blockedReferrers ?? [];
          const currentAllowed = library.AllowedReferrers ?? [];
          const currentBlocked = library.BlockedReferrers ?? [];
          const referrerCalls = [
            ...allowed
              .filter((host) => !currentAllowed.includes(host))
              .map((host) => addAllowedReferrer({ id: attrs.libraryId, Hostname: host })),
            ...currentAllowed
              .filter((host) => !allowed.includes(host))
              .map((host) => removeAllowedReferrer({ id: attrs.libraryId, Hostname: host })),
            ...blocked
              .filter((host) => !currentBlocked.includes(host))
              .map((host) => addBlockedReferrer({ id: attrs.libraryId, Hostname: host })),
            ...currentBlocked
              .filter((host) => !blocked.includes(host))
              .map((host) => removeBlockedReferrer({ id: attrs.libraryId, Hostname: host })),
          ];
          yield* Effect.all(referrerCalls, { discard: true });

          if (!settingsChanged && referrerCalls.length === 0) return attrs;
          const fresh = yield* get({ id: attrs.libraryId });
          return (yield* complete(fresh)).attrs;
        }),

        // Deleting a library deletes its pull zone, storage zone, videos and
        // collections with it.
        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.libraryId }).pipe(
            Effect.catchTag("VideoLibraryNotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ name }) {
          const library = yield* findByName(name);
          return library ? (yield* complete(library)).attrs : undefined;
        }),
      };
    }),
  );
