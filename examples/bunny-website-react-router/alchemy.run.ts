import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteReactRouterExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.ReactRouter("Web", {
      env: { GREETING: "Hello from React Router on bunny.net!" },
      // Only hash the files that affect the build, so unchanged sources
      // skip the React Router build (and the deploy) entirely.
      memo: {
        include: [
          "app/**",
          "public/**",
          "package.json",
          "react-router.config.ts",
          "vite.config.ts",
        ],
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
