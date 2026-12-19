import * as Bunny from "@alchemy.run/bunny";
import { expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

// Resource Effects declared at module scope, as in a typical stack file.
const Files = Bunny.Storage.StorageZone("Files", {});
const Dns = Bunny.DNS.Zone("Dns", { domain: "example.com" });
const Videos = Bunny.Stream.VideoLibrary("Videos", {});
const Cdn = Bunny.CDN.PullZone("Cdn", { originUrl: "https://example.com" });
const App = Bunny.Containers.Application("App", { image: "nginx:1" });
const Db = Bunny.Database.Database("Db", {});
const Script = Bunny.Scripting.EdgeScript("Script", { main: "./src/api.ts" });
const Waf = Effect.gen(function* () {
  const cdn = yield* Cdn;
  return yield* Bunny.Shield.Zone("Waf", { pullZoneId: cdn.pullZoneId });
});

// One binding per scaffolding family (`ZoneHttp`, `LibraryHttp`,
// `PullZoneHttp`, `ApplicationHttp`, `EdgeScriptHttp`, the database's scoped
// key and its token, Shield's `ZoneHttp`, and Logging's own). Each takes the
// Effect that declares its resource, and the resource that Effect yields.
const typeCases = () =>
  Effect.gen(function* () {
    const files = yield* Files;
    yield* Bunny.Storage.ReadZone(Files);
    yield* Bunny.Storage.ReadZone(files);

    const dns = yield* Dns;
    yield* Bunny.DNS.ReadZone(Dns);
    yield* Bunny.DNS.ReadZone(dns);

    const videos = yield* Videos;
    yield* Bunny.Stream.ReadLibrary(Videos);
    yield* Bunny.Stream.ReadLibrary(videos);

    const cdn = yield* Cdn;
    yield* Bunny.CDN.PurgeCache(Cdn);
    yield* Bunny.CDN.PurgeCache(cdn);
    yield* Bunny.Logging.ReadLogs(Cdn);
    yield* Bunny.Logging.ReadLogs(cdn);

    const app = yield* App;
    yield* Bunny.Containers.Restart(App);
    yield* Bunny.Containers.Restart(app);

    const script = yield* Script;
    yield* Bunny.Scripting.ListLogs(Script);
    yield* Bunny.Scripting.ListLogs(script);

    const waf = yield* Waf;
    yield* Bunny.Shield.ReadMetrics(Waf);
    yield* Bunny.Shield.ReadMetrics(waf);

    const db = yield* Db;
    yield* Bunny.Database.GetUsage(Db);
    yield* Bunny.Database.GetUsage(db);
    // Options follow either shape.
    yield* Bunny.Database.Connect(Db, { authorization: "read-only" });
    yield* Bunny.Database.Connect(db, { authorization: "read-only" });

    // @ts-expect-error A name is not a storage zone.
    yield* Bunny.Storage.ReadZone("files");
    // @ts-expect-error A DNS zone is not a storage zone.
    yield* Bunny.Storage.ReadZone(dns);
  });

test.effect(
  "bindings take the Effect that declares a resource and the resource it yields (compiled by the workspace check)",
  () =>
    Effect.sync(() => {
      expect(typeof typeCases).toBe("function");
    }),
  { tags: ["unit", "provider:bunny"] },
);
