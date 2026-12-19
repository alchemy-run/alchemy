import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:storage", "live"];

const waitUntilGone = (id: number) =>
  core.getStorageZone({ id }).pipe(
    Effect.map((zone) => (zone.Deleted === true ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("StorageZoneNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a storage zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Storage.StorageZone("Files", {});
        }),
      );
      expect(created.storageZoneId).toEqual(expect.any(Number));
      expect(created.region).toEqual("DE");
      expect(created.tier).toEqual("standard");
      expect(created.replicationRegions).toEqual([]);
      expect(created.rewrite404To200).toEqual(false);

      const fetched = yield* core.getStorageZone({ id: created.storageZoneId });
      expect(fetched.Name).toEqual(created.name);
      expect(fetched.StorageHostname).toEqual(created.storageHostname);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Storage.StorageZone("Files", {
            custom404FilePath: "/index.html",
            rewrite404To200: true,
          });
        }),
      );
      expect(updated.storageZoneId).toEqual(created.storageZoneId);
      expect(updated.custom404FilePath).toEqual("/index.html");
      expect(updated.rewrite404To200).toEqual(true);

      const refetched = yield* core.getStorageZone({ id: created.storageZoneId });
      expect(refetched.Custom404FilePath).toEqual("/index.html");
      expect(refetched.Rewrite404To200).toEqual(true);

      // Clearing the props restores the defaults.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Storage.StorageZone("Files", {});
        }),
      );
      expect(cleared.custom404FilePath).toBeUndefined();
      expect(cleared.rewrite404To200).toEqual(false);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Storage.StorageZone("Files", {});
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.storageZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the region changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Storage.StorageZone("Regional", { region: "DE" });
        }),
      );
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Storage.StorageZone("Regional", { region: "NY" });
        }),
      );
      expect(second.storageZoneId).not.toEqual(first.storageZoneId);
      expect(second.region).toEqual("NY");
      expect(yield* waitUntilGone(first.storageZoneId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.storageZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
