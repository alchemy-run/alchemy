import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteNuxtExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.Nuxt("NuxtSite", {
      // Only hash the files that affect the build, so unchanged sources
      // skip the Nuxt build (and the deploy) entirely.
      memo: {
        include: [
          "app/**",
          "server/**",
          "public/**",
          "package.json",
          "nuxt.config.ts",
          "tsconfig.json",
        ],
      },
      env: {
        GREETING: "Hello from Nuxt on bunny.net!",
      },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      scriptId: site.server?.scriptId,
    };
  }),
);
