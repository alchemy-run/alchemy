import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyCdnStorageExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    // The origin: a private storage zone.
    const files = yield* Bunny.Storage.StorageZone("Files", {});

    // The CDN in front of it, on `<name>.b-cdn.net`.
    const cdn = yield* Bunny.CDN.PullZone("Cdn", {
      storageZoneId: files.storageZoneId,
    });

    // An edge rule: browsers may keep text files for an hour.
    const rule = yield* Bunny.CDN.EdgeRule("TextCache", {
      pullZoneId: cdn.pullZoneId,
      actionType: "setResponseHeader",
      actionParameter1: "Cache-Control",
      actionParameter2: "public, max-age=3600",
      triggers: [{ type: "urlExtension", patternMatches: ["txt"] }],
      description: "Browser cache for text files",
    });

    // Uploads `./public` on deploy, deletes what is no longer there, and
    // purges the changed URLs from the pull zone's cache.
    const assets = yield* Bunny.Website.AssetDeployment("Assets", {
      storageZone: files,
      sourcePath: "./public",
      pullZone: cdn,
    });

    return {
      url: cdn.url,
      pullZoneId: cdn.pullZoneId,
      storageZoneId: files.storageZoneId,
      edgeRuleId: rule.edgeRuleId,
      fileCount: assets.fileCount,
    };
  }),
);
