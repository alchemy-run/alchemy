import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:stream", "live"];

const untilGone = <E, R>(probe: Effect.Effect<"gone" | "found", E, R>) =>
  probe.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const libraryGone = (id: number) =>
  untilGone(
    core.getVideoLibrary({ id }).pipe(
      Effect.as("found" as const),
      Effect.catchTag("VideoLibraryNotFound", () => Effect.succeed("gone" as const)),
    ),
  );

const pullZoneGone = (id: number) =>
  untilGone(
    core.getPullZone({ id }).pipe(
      Effect.as("found" as const),
      Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone" as const)),
    ),
  );

const storageZoneGone = (id: number) =>
  untilGone(
    core.getStorageZone({ id }).pipe(
      Effect.map((zone) => (zone.Deleted === true ? ("gone" as const) : ("found" as const))),
      Effect.catchTag("StorageZoneNotFound", () => Effect.succeed("gone" as const)),
    ),
  );

test.provider(
  "create, update, and delete a video library",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Videos", {});
        }),
      );
      expect(created.libraryId).toEqual(expect.any(Number));
      expect(created.replicationRegions).toEqual([]);
      expect(created.cdnHostname).toMatch(/^vz-.+\.b-cdn\.net$/);

      const fetched = yield* core.getVideoLibrary({ id: created.libraryId });
      expect(fetched.Name).toEqual(created.name);
      expect(fetched.PullZoneId).toEqual(created.pullZoneId);
      expect(fetched.StorageZoneId).toEqual(created.storageZoneId);
      expect(fetched.EnabledResolutions).toEqual("240p,360p,480p,720p,1080p");
      expect(fetched.AllowDirectPlay).toEqual(true);
      const pullZone = yield* core.getPullZone({ id: created.pullZoneId });
      expect(pullZone.StorageZoneId).toEqual(created.storageZoneId);
      expect(pullZone.ZoneSecurityEnabled).toEqual(false);

      // Every mutable prop changes in place, the name included.
      const renamed = `alchemy-${stack.stage}-videos-renamed`;
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Videos", {
            name: renamed,
            enabledResolutions: ["240p", "720p"],
            keepOriginalFiles: false,
            mp4Fallback: false,
            transcription: { languages: ["en", "de"], generateChapters: true },
            directPlay: false,
            allowedReferrers: ["a.example.com", "b.example.com"],
            blockedReferrers: ["c.example.com"],
            blockNoneReferrer: false,
            tokenAuthentication: true,
            tokenIpVerification: true,
            playerTokenAuthentication: true,
            geoBlocking: { blockedCountries: ["kp"] },
            webhookUrl: "https://example.com/hooks/stream",
            watermark: { left: 80, top: 5, width: 10, height: 12 },
            playerKeyColor: "#112233",
            uiLanguage: "de",
            controls: ["play", "progress"],
            playbackSpeeds: [1, 2],
            customHtml: "<style>.x{}</style>",
            vastTagUrl: "https://example.com/vast",
            showHeatmap: true,
            rememberPlayerPosition: true,
            captionsFontSize: 24,
            captionsFontColor: "#eee",
            captionsBackground: "#111",
            fontFamily: "Roboto",
          });
        }),
      );
      expect(updated.libraryId).toEqual(created.libraryId);
      expect(updated.name).toEqual(renamed);

      const refetched = yield* core.getVideoLibrary({ id: created.libraryId });
      expect(refetched).toMatchObject({
        Name: renamed,
        EnabledResolutions: "240p,720p",
        KeepOriginalFiles: false,
        EnableMP4Fallback: false,
        EnableTranscribing: true,
        EnableTranscribingChaptersGeneration: true,
        AllowDirectPlay: false,
        BlockedReferrers: ["c.example.com"],
        BlockNoneReferrer: false,
        PlayerTokenAuthenticationEnabled: true,
        GeoBlocking: { Enabled: true, AllowedCountries: [], BlockedCountries: ["KP"] },
        WebhookUrl: "https://example.com/hooks/stream",
        WatermarkPositionLeft: 80,
        WatermarkPositionTop: 5,
        WatermarkWidth: 10,
        WatermarkHeight: 12,
        PlayerKeyColor: "#112233",
        UILanguage: "de",
        Controls: "play,progress",
        PlaybackSpeeds: "1,2",
        CustomHTML: "<style>.x{}</style>",
        VastTagUrl: "https://example.com/vast",
        ShowHeatmap: true,
        RememberPlayerPosition: true,
        CaptionsFontSize: 24,
        CaptionsFontColor: "#eee",
        CaptionsBackground: "#111",
        FontFamily: "Roboto",
      });
      expect([...(refetched.TranscribingCaptionLanguages ?? [])].sort()).toEqual(["de", "en"]);
      expect([...(refetched.AllowedReferrers ?? [])].sort()).toEqual([
        "a.example.com",
        "b.example.com",
      ]);
      const secured = yield* core.getPullZone({ id: created.pullZoneId });
      expect(secured.ZoneSecurityEnabled).toEqual(true);
      expect(secured.ZoneSecurityIncludeHashRemoteIP).toEqual(true);

      // One referrer dropped, the rest untouched.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Videos", {
            name: renamed,
            allowedReferrers: ["b.example.com"],
            webhookUrl: "https://example.com/hooks/stream",
          });
        }),
      );
      const trimmed = yield* core.getVideoLibrary({ id: created.libraryId });
      expect(trimmed.AllowedReferrers).toEqual(["b.example.com"]);
      expect(trimmed.BlockedReferrers).toEqual([]);
      expect(trimmed.WebhookUrl).toEqual("https://example.com/hooks/stream");
      expect(trimmed.Controls).toEqual(fetched.Controls);

      // Clearing the props restores the defaults and the generated name.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Videos", {});
        }),
      );
      expect(cleared.libraryId).toEqual(created.libraryId);
      expect(cleared.name).toEqual(created.name);
      const restored = yield* core.getVideoLibrary({ id: created.libraryId });
      for (const key of [
        "Name",
        "EnabledResolutions",
        "KeepOriginalFiles",
        "EnableMP4Fallback",
        "EnableTranscribing",
        "EnableTranscribingChaptersGeneration",
        "TranscribingCaptionLanguages",
        "AllowDirectPlay",
        "AllowedReferrers",
        "BlockedReferrers",
        "BlockNoneReferrer",
        "PlayerTokenAuthenticationEnabled",
        "GeoBlocking",
        "WatermarkPositionLeft",
        "WatermarkPositionTop",
        "WatermarkWidth",
        "WatermarkHeight",
        "PlayerKeyColor",
        "UILanguage",
        "Controls",
        "PlaybackSpeeds",
        "ShowHeatmap",
        "RememberPlayerPosition",
        "CaptionsFontSize",
        "CaptionsFontColor",
        "CaptionsBackground",
        "FontFamily",
      ] as const) {
        expect([key, restored[key]]).toEqual([key, fetched[key]]);
      }
      // bunny.net clears a string to "", where a new library has null.
      expect(restored.WebhookUrl).toEqual("");
      expect(restored.CustomHTML).toEqual("");
      expect(restored.VastTagUrl).toEqual("");
      const unsecured = yield* core.getPullZone({ id: created.pullZoneId });
      expect(unsecured.ZoneSecurityEnabled).toEqual(false);
      expect(unsecured.ZoneSecurityIncludeHashRemoteIP).toEqual(false);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Videos", {});
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // Deleting the library takes its pull zone and storage zone with it.
      yield* stack.destroy();
      expect(yield* libraryGone(created.libraryId)).toEqual("gone");
      expect(yield* pullZoneGone(created.pullZoneId)).toEqual("gone");
      expect(yield* storageZoneGone(created.storageZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the replication regions change",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Replicated", {});
        }),
      );
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Stream.VideoLibrary("Replicated", { replicationRegions: ["ny"] });
        }),
      );
      expect(second.libraryId).not.toEqual(first.libraryId);
      expect(second.replicationRegions).toEqual(["NY"]);
      const fetched = yield* core.getVideoLibrary({ id: second.libraryId });
      expect(fetched.ReplicationRegions).toEqual(["NY"]);
      expect(yield* libraryGone(first.libraryId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* libraryGone(second.libraryId)).toEqual("gone");
      expect(yield* pullZoneGone(second.pullZoneId)).toEqual("gone");
      expect(yield* storageZoneGone(second.storageZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
