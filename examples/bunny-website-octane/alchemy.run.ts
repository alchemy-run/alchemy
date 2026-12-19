import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteOctaneExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.Octane("Web", {
      env: { GREETING: "Hello from Octane on bunny.net!" },
      // Only hash the files that affect the build, so unchanged sources
      // skip the Octane build (and the deploy) entirely.
      memo: {
        include: [
          "src/**",
          "public/**",
          "index.html",
          "package.json",
          "octane.config.ts",
          "vite.config.ts",
        ],
      },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      scriptId: site.server?.scriptId,
    };
  }),
);
