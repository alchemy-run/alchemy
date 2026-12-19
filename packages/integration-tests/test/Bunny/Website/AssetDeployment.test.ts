import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { assertSiteGone, tags, waitForPage, zoneFiles } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** A storage zone behind a pull zone, with `dir` deployed into it. */
const site = (dir: string, options: { password?: string } = {}) =>
  Effect.gen(function* () {
    const zone = yield* Bunny.Storage.StorageZone("Files", {});
    const cdn = yield* Bunny.CDN.PullZone("Cdn", { storageZoneId: zone.storageZoneId });
    const assets = yield* Bunny.Website.AssetDeployment("Assets", {
      storageZone:
        options.password === undefined
          ? zone
          : { name: zone.name, region: zone.region, password: Redacted.make(options.password) },
      sourcePath: dir,
      exclude: ["skipped.txt"],
      pullZone: cdn,
    });
    return { zone, cdn, assets };
  });

const actions = (plan: { resources: Record<string, { action: string }> }) =>
  Object.fromEntries(Object.entries(plan.resources).map(([id, node]) => [id, node.action]));

test.provider(
  "upload a directory behind a pull zone, sync changed and removed files, purge, and delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bunny-assets-" });
      yield* fs.makeDirectory(path.join(dir, "dir"));
      yield* fs.writeFileString(path.join(dir, "index.html"), "<h1>v1</h1>");
      yield* fs.writeFileString(path.join(dir, "a.txt"), "one");
      yield* fs.writeFileString(path.join(dir, "dir", "b.txt"), "b");
      yield* fs.writeFileString(path.join(dir, "skipped.txt"), "not uploaded");

      const created = yield* stack.deploy(site(dir));
      expect(created.assets.storageZoneName).toEqual(created.zone.name);
      expect(created.assets.fileCount).toEqual(3);
      expect([...created.assets.uploaded].sort()).toEqual(["a.txt", "dir/b.txt", "index.html"]);
      expect(created.assets.deleted).toEqual([]);
      // Nothing was in the zone, so no cache could hold it.
      expect(created.assets.purged).toEqual([]);
      expect(yield* zoneFiles(created.zone)).toEqual(["a.txt", "dir", "index.html"]);
      expect(yield* zoneFiles(created.zone, "dir/")).toEqual(["b.txt"]);
      // Through the pull zone, which now caches the file.
      const url = `${created.cdn.url}/a.txt`;
      yield* waitForPage(url, (page) => page.status === 200 && page.body === "one");

      // An unchanged redeploy plans nothing.
      expect(actions(yield* stack.plan(site(dir)))).toEqual({
        Files: "noop",
        Cdn: "noop",
        Assets: "noop",
      });

      // Change a file, remove a directory, add a file: no prop changes, the
      // plan still sees it.
      yield* fs.writeFileString(path.join(dir, "a.txt"), "two");
      yield* fs.remove(path.join(dir, "dir"), { recursive: true });
      yield* fs.writeFileString(path.join(dir, "c.txt"), "c");
      expect(actions(yield* stack.plan(site(dir)))).toEqual({
        Files: "noop",
        Cdn: "noop",
        Assets: "update",
      });
      const synced = yield* stack.deploy(site(dir));
      expect([...synced.assets.uploaded].sort()).toEqual(["a.txt", "c.txt"]);
      expect(synced.assets.deleted).toEqual(["dir/b.txt"]);
      expect(synced.assets.fileCount).toEqual(3);
      // The changed and the deleted file are purged; the new one was never cached.
      expect(synced.assets.purged).toEqual([
        `https://${created.cdn.hostname}/a.txt`,
        `https://${created.cdn.hostname}/dir/b.txt`,
      ]);
      expect(yield* zoneFiles(created.zone)).toEqual(["a.txt", "c.txt", "index.html"]);
      yield* waitForPage(url, (page) => page.status === 200 && page.body === "two", {
        spacing: "1 second",
        times: 10,
      });

      // A changed page purges the whole zone.
      yield* fs.writeFileString(path.join(dir, "index.html"), "<h1>v2</h1>");
      const paged = yield* stack.deploy(site(dir));
      expect(paged.assets.uploaded).toEqual(["index.html"]);
      expect(paged.assets.purged).toEqual("all");
      expect(paged.assets.version).not.toEqual(synced.assets.version);

      yield* stack.destroy();
      yield* assertSiteGone({
        pullZoneId: created.cdn.pullZoneId,
        storageZoneId: created.zone.storageZoneId,
      });
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

test.provider(
  "a refused password fails naming the zone and keeps the files; a deleted zone is gone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bunny-assets-" });
      yield* fs.writeFileString(path.join(dir, "a.txt"), "one");

      const created = yield* stack.deploy(site(dir));
      expect(yield* zoneFiles(created.zone)).toEqual(["a.txt"]);

      // The storage host answers 401 for a wrong password exactly as it does
      // for a deleted zone. The zone is on the account, so this is a failure,
      // and the deployment and its files stay.
      yield* fs.writeFileString(path.join(dir, "b.txt"), "two");
      const error = yield* stack
        .deploy(site(dir, { password: "not-the-password" }))
        .pipe(Effect.flip);
      expect(String(error)).toContain(`Storage zone "${created.zone.name}" refused its password`);
      expect(yield* zoneFiles(created.zone)).toEqual(["a.txt"]);

      // With the zone's password again, the same deployment carries on: only
      // the new file is uploaded.
      const recovered = yield* stack.deploy(site(dir));
      expect(recovered.assets.uploaded).toEqual(["b.txt"]);
      expect(yield* zoneFiles(created.zone)).toEqual(["a.txt", "b.txt"]);

      // The zone is deleted behind the stack's back: once its password is
      // refused, the account API says it is gone, and destroy has nothing
      // left to delete.
      yield* core.deleteStorageZone({ id: created.zone.storageZoneId });
      const refused = yield* zoneFiles(created.zone).pipe(
        Effect.as("answers" as const),
        Effect.catchTag("Unauthorized", () => Effect.succeed("refused" as const)),
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (status) => status === "refused",
          times: 20,
        }),
      );
      expect(refused).toEqual("refused");

      yield* stack.destroy();
      yield* assertSiteGone({
        pullZoneId: created.cdn.pullZoneId,
        storageZoneId: created.zone.storageZoneId,
      });
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);
