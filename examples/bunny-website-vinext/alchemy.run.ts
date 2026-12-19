import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyWebsiteVinextExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.Vinext("Web", {
      env: { GREETING: "Hello from vinext on an Edge Script!" },
      // Only hash the files that affect the build, so unchanged sources
      // skip the vinext build (and the deploy) entirely.
      memo: {
        include: ["app/**", "public/**", "package.json", "vite.config.ts", "tsconfig.json"],
      },
    });

    return { url: site.url };
  }),
);
