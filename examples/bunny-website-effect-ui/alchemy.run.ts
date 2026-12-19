import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteEffectUIExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.EffectUI("Web", {
      // `serverOutDir` in vite.config.ts emits a server handler: deploy it
      // to an Edge Script beside the prerendered pages.
      output: "server",
      // Only hash the files that affect the build, so unchanged sources
      // skip the Vite build (and the deploy) entirely.
      memo: {
        include: ["index.html", "src/**", "public/**", "package.json", "vite.config.ts"],
      },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      storageZoneId: site.storageZone?.storageZoneId,
      scriptId: site.server?.scriptId,
    };
  }),
);
