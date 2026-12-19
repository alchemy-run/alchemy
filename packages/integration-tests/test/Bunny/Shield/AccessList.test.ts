import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as shield from "@distilled.cloud/bunny/shield";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:shield", "live"];

const waitUntilGone = (id: number) =>
  core.getPullZone({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const listStatus = (shieldZoneId: number, id: number) =>
  shield.getCustomAccessList({ shieldZoneId, id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("AccessListNotFound", () => Effect.succeed("gone" as const)),
  );

/** The zone's custom lists as it lists them: id, name, type, switch, action. */
const customLists = (shieldZoneId: number) =>
  shield
    .getAccessLists({ shieldZoneId })
    .pipe(
      Effect.map((lists) =>
        (lists.customLists ?? []).map((list) => [
          list.listId,
          list.name,
          list.type,
          list.isEnabled,
          list.action,
        ]),
      ),
    );

test.provider(
  "create, update, retype, and delete an access list",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          const list = yield* Bunny.Shield.AccessList("Blocked", {
            shieldZoneId: zone.shieldZoneId,
            type: "ip",
            entries: ["192.0.2.1", "192.0.2.7"],
            action: "block",
          });
          return { cdn, zone, list };
        }),
      );
      const shieldZoneId = created.zone.shieldZoneId;
      expect(created.list.shieldZoneId).toEqual(shieldZoneId);
      expect(created.list.accessListId).toBeGreaterThan(0);
      expect(created.list.type).toEqual("ip");
      expect(created.list.entryCount).toEqual(2);
      expect(created.list.action).toEqual("block");
      expect(created.list.enabled).toEqual(true);

      const initial = yield* shield.getCustomAccessList({
        shieldZoneId,
        id: created.list.accessListId,
      });
      expect(initial.data?.content).toEqual("192.0.2.1\n192.0.2.7");
      expect(yield* customLists(shieldZoneId)).toEqual([
        [created.list.accessListId, created.list.name, 0, true, 2],
      ]);

      // Rename, change the entries and the action, and switch it off, in place.
      const program = Effect.gen(function* () {
        const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
        const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
        const list = yield* Bunny.Shield.AccessList("Blocked", {
          shieldZoneId: zone.shieldZoneId,
          name: `${stack.stage} staged`,
          type: "ip",
          entries: ["192.0.2.9", "198.51.100.4", "203.0.113.20"],
          action: "challenge",
          enabled: false,
        });
        return { cdn, zone, list };
      });
      const updated = yield* stack.deploy(program);
      expect(updated.list.accessListId).toEqual(created.list.accessListId);
      expect(updated.list.configurationId).toEqual(created.list.configurationId);
      expect(updated.list.name).toEqual(`${stack.stage} staged`);
      expect(updated.list.entryCount).toEqual(3);
      expect(updated.list.action).toEqual("challenge");
      expect(updated.list.enabled).toEqual(false);

      const changed = yield* shield.getCustomAccessList({
        shieldZoneId,
        id: created.list.accessListId,
      });
      expect(changed.data?.content).toEqual("192.0.2.9\n198.51.100.4\n203.0.113.20");
      expect(yield* customLists(shieldZoneId)).toEqual([
        [created.list.accessListId, `${stack.stage} staged`, 0, false, 3],
      ]);

      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
        "noop",
        "noop",
        "noop",
      ]);

      // The type can't change in place. The Basic plan allows one list, so
      // the old one is deleted before the new one is created.
      const retyped = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          const list = yield* Bunny.Shield.AccessList("Blocked", {
            shieldZoneId: zone.shieldZoneId,
            name: `${stack.stage} staged`,
            type: "cidr",
            entries: ["203.0.113.0/24"],
            action: "bypass",
          });
          return { cdn, zone, list };
        }),
      );
      expect(retyped.list.accessListId).not.toEqual(created.list.accessListId);
      expect(retyped.list.type).toEqual("cidr");
      expect(yield* listStatus(shieldZoneId, created.list.accessListId)).toEqual("gone");
      expect(yield* customLists(shieldZoneId)).toEqual([
        [retyped.list.accessListId, `${stack.stage} staged`, 1, true, 5],
      ]);

      // The Basic plan's one list is taken: a second one is the typed limit.
      const second = yield* shield
        .createCustomAccessList({ shieldZoneId, name: "probe", type: 0, content: "192.0.2.1" })
        .pipe(Effect.flip);
      expect(second._tag).toEqual("AccessListLimitReached");

      yield* stack.destroy();
      expect(yield* listStatus(shieldZoneId, retyped.list.accessListId)).toEqual("gone");
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the access list moves to another Shield zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both Shield zones stay deployed while the list moves between them.
      const program = (target: "a" | "b") =>
        Effect.gen(function* () {
          const cdnA = yield* Bunny.CDN.PullZone("A", { originUrl: "https://example.com" });
          const cdnB = yield* Bunny.CDN.PullZone("B", { originUrl: "https://example.com" });
          const a = yield* Bunny.Shield.Zone("ShieldA", { pullZoneId: cdnA.pullZoneId });
          const b = yield* Bunny.Shield.Zone("ShieldB", { pullZoneId: cdnB.pullZoneId });
          const list = yield* Bunny.Shield.AccessList("Office", {
            shieldZoneId: target === "a" ? a.shieldZoneId : b.shieldZoneId,
            type: "asn",
            entries: ["64496"],
            action: "allow",
          });
          return { cdnA, cdnB, a, b, list };
        });

      const first = yield* stack.deploy(program("a"));
      expect(first.list.shieldZoneId).toEqual(first.a.shieldZoneId);
      expect(yield* customLists(first.a.shieldZoneId)).toEqual([
        [first.list.accessListId, first.list.name, 2, true, 1],
      ]);
      expect(yield* customLists(first.b.shieldZoneId)).toEqual([]);

      const second = yield* stack.deploy(program("b"));
      expect(second.list.shieldZoneId).toEqual(first.b.shieldZoneId);
      expect(second.list.accessListId).not.toEqual(first.list.accessListId);
      expect(yield* customLists(first.a.shieldZoneId)).toEqual([]);
      expect(yield* customLists(first.b.shieldZoneId)).toEqual([
        [second.list.accessListId, second.list.name, 2, true, 1],
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(first.cdnA.pullZoneId)).toEqual("gone");
      expect(yield* waitUntilGone(first.cdnB.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
