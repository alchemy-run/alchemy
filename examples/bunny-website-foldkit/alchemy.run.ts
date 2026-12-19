import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteFoldkitExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.Foldkit("Foldkit", {
      // Only hash the files that affect the build, so unchanged sources
      // skip the Vite build (and the upload) entirely.
      memo: {
        include: ["src/**", "index.html", "package.json", "vite.config.ts"],
      },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      storageZoneId: site.storageZone?.storageZoneId,
    };
  }),
);
