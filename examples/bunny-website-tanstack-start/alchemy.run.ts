import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteTanStackStartExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.TanStackStart("Website", {
      // Only hash the files that affect the build, so unchanged sources
      // skip the Vite build (and the deploy) entirely.
      memo: {
        include: ["src/**", "package.json", "vite.config.ts"],
      },
      env: {
        GREETING: "Hello from TanStack Start on bunny.net!",
      },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      scriptId: site.server?.scriptId,
    };
  }),
);
