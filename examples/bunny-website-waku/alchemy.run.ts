import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteWakuExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.Waku("WakuSite", {
      // Only hash the files that affect the build, so unchanged sources
      // skip the Waku build (and the deploy) entirely.
      memo: {
        include: ["src/**", "public/**", "package.json", "waku.config.ts"],
      },
      env: {
        GREETING: "Hello from Waku on bunny.net!",
      },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      scriptId: site.server?.scriptId,
    };
  }),
);
