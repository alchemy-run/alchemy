import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyStaticSiteExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Bunny.Website.StaticSite("Site", {
      command: "bun run build",
      outdir: "dist",
      // Unknown paths answer with this page and a real 404.
      errorPage: "404.html",
      // Vite writes content-hashed files here: browsers keep them for a year.
      immutableDirectory: "assets",
      memo: { include: ["index.html", "src/**", "public/**", "package.json"] },
      dev: { command: "bun run dev:site" },
    });

    return {
      url: site.url,
      pullZoneId: site.pullZone?.pullZoneId,
      storageZoneId: site.storageZone?.storageZoneId,
    };
  }),
);
