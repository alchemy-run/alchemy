import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:account", "live"];

const waitUntilGone = (id: string) =>
  core.getScopedApiKey({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("ScopedApiKeyNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** Status of a `GET` on the bunny.net API made with `key` instead of the account key. */
const statusWith = (key: Redacted.Redacted<string>, path: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`https://api.bunny.net${path}`, {
      headers: { AccessKey: Redacted.value(key) },
    });
    return response.status;
  });

test.provider(
  "create a scoped API key, reissue it when its permissions change, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Account.ApiKey("Reader", {
            description: "alchemy test",
            permissions: ["StorageZone.Read"],
          });
        }),
      );
      expect(created.apiKeyId).toEqual(expect.any(String));
      expect(Redacted.value(created.key)).toMatch(/^bnyscpd_/);
      expect(created.permissions).toEqual(["storagezone.read"]);
      expect(created.resources).toEqual({ storagezone: ["*"] });
      expect(created.globalAllow).toEqual(false);

      const fetched = yield* core.getScopedApiKey({ id: created.apiKeyId });
      expect(fetched.Name).toEqual(created.name);
      expect(fetched.Description).toEqual("alchemy test");
      expect(fetched.Permissions).toEqual(["storagezone.read"]);
      expect(fetched.Resources).toEqual({ storagezone: [{ Id: "*", Name: null }] });

      // The key works for what it was granted, and for nothing else.
      const allowed = yield* statusWith(created.key, "/storagezone?page=1&perPage=5").pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (status) => status === 200,
          times: 10,
        }),
      );
      expect(allowed).toEqual(200);
      const denied = yield* statusWith(created.key, "/pullzone?page=1&perPage=5");
      // A valid key without the permission is 403 `scopedApiKey.forbidden`;
      // 401 is an unknown key.
      expect(denied).toEqual(403);

      // An unchanged redeploy plans nothing and keeps the value.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Account.ApiKey("Reader", {
            description: "alchemy test",
            permissions: ["StorageZone.Read"],
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // bunny.net can't change a key: new permissions issue a new one.
      const reissued = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Account.ApiKey("Reader", {
            description: "alchemy test",
            permissions: ["StorageZone.Read", "PullZone.Read"],
            validIps: ["203.0.113.0/24"],
            expiry: "2031-01-01T00:00:00Z",
          });
        }),
      );
      expect(reissued.apiKeyId).not.toEqual(created.apiKeyId);
      expect(Redacted.value(reissued.key)).toMatch(/^bnyscpd_/);
      expect(Redacted.value(reissued.key)).not.toEqual(Redacted.value(created.key));
      expect(yield* waitUntilGone(created.apiKeyId)).toEqual("gone");

      const refetched = yield* core.getScopedApiKey({ id: reissued.apiKeyId });
      expect([...(refetched.Permissions ?? [])].sort()).toEqual([
        "pullzone.read",
        "storagezone.read",
      ]);
      expect(refetched.ValidIps).toEqual(["203.0.113.0/24"]);
      expect(refetched.Expiry).toEqual("2031-01-01T00:00:00");

      // The reissued key's stored expiry (no zone) equals the prop: no drift.
      const replan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Account.ApiKey("Reader", {
            description: "alchemy test",
            permissions: ["StorageZone.Read", "PullZone.Read"],
            validIps: ["203.0.113.0/24"],
            expiry: "2031-01-01T00:00:00Z",
          });
        }),
      );
      expect(Object.values(replan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(reissued.apiKeyId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "scope a named key to one storage zone and replace it under the same name",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy-test-${stack.stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-zone-key`;

      const program = (permissions: Bunny.Account.ApiKeyPermission[]) =>
        Effect.gen(function* () {
          const zone = yield* Bunny.Storage.StorageZone("KeyZone", {});
          const key = yield* Bunny.Account.ApiKey("ZoneKey", {
            name,
            permissions,
            resources: { storagezone: [zone.storageZoneId] },
          });
          return { zoneId: zone.storageZoneId, apiKeyId: key.apiKeyId, resources: key.resources };
        });

      const first = yield* stack.deploy(program(["StorageZone.Read"]));
      expect(first.resources).toEqual({ storagezone: [String(first.zoneId)] });
      const fetched = yield* core.getScopedApiKey({ id: first.apiKeyId });
      expect(fetched.Name).toEqual(name);
      expect(fetched.Resources?.storagezone?.map((entry) => entry.Id)).toEqual([
        String(first.zoneId),
      ]);

      // The name is unique on the account: the old key is deleted first.
      const second = yield* stack.deploy(program(["StorageZone.Read", "StorageZone.Update"]));
      expect(second.apiKeyId).not.toEqual(first.apiKeyId);
      expect(second.zoneId).toEqual(first.zoneId);
      expect(yield* waitUntilGone(first.apiKeyId)).toEqual("gone");
      const refetched = yield* core.getScopedApiKey({ id: second.apiKeyId });
      expect(refetched.Name).toEqual(name);
      expect([...(refetched.Permissions ?? [])].sort()).toEqual([
        "storagezone.read",
        "storagezone.update",
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.apiKeyId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
