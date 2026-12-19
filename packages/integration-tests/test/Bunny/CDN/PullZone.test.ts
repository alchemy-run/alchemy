import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:cdn", "live"];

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

const tagRecord = (id: number) =>
  core
    .getPullZoneTags({ id })
    .pipe(
      Effect.map((list) => Object.fromEntries(list.map((tag) => [tag.Key ?? "", tag.Value ?? ""]))),
    );

// Pull zone names are unique across bunny.net, so an explicit one carries the stage.
const nameOf = (stage: string, label: string) =>
  `alchemy-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${label}`;

// Every prop here differs from bunny.net's default.
const configured: Bunny.CDN.PullZoneProps = {
  originUrl: "https://example.org",
  originHostHeader: "www.example.org",
  verifyOriginSsl: true,
  originConnectTimeout: 5,
  tier: "volume",
  geoZones: ["eu", "us"],
  cacheMaxAge: 3600,
  browserCacheMaxAge: 60,
  ignoreQueryStrings: false,
  queryStringVaryParameters: ["v", "lang"],
  useStaleWhileOffline: true,
  disableCookies: false,
  webpVary: true,
  allowedReferrers: ["example.org", "*.example.org"],
  blockedReferrers: ["spam.example.net"],
  blockedIps: ["203.0.113.7"],
  blockedCountries: ["KP"],
  tokenAuthentication: true,
  blockPostRequests: true,
  cors: false,
  corsExtensions: ["css", "js"],
  requestLimit: 100,
  connectionLimitPerIp: 20,
  logging: false,
  logIpAnonymization: false,
  logFormat: "plain",
  logForwarding: {
    hostname: "logs.example.org",
    port: 6514,
    protocol: "tcpEncrypted",
    token: Redacted.make("forwarding-token"),
  },
  tags: { team: "web", env: "test" },
};

test.provider(
  "create, update, and delete a pull zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
        }),
      );
      expect(created.pullZoneId).toEqual(expect.any(Number));
      expect(created.hostname).toEqual(`${created.name}.b-cdn.net`);
      expect(created.url).toEqual(`https://${created.name}.b-cdn.net`);
      expect(created.originUrl).toEqual("https://example.com");
      expect(created.storageZoneId).toBeUndefined();
      expect(created.tier).toEqual("standard");
      expect(created.tags).toEqual({});
      expect(Redacted.value(created.securityKey).length).toBeGreaterThan(8);

      const fetched = yield* core.getPullZone({ id: created.pullZoneId });
      expect(fetched.Name).toEqual(created.name);
      expect(fetched.OriginUrl).toEqual("https://example.com");
      expect(fetched.IgnoreQueryStrings).toEqual(true);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Site", configured);
        }),
      );
      expect(updated.pullZoneId).toEqual(created.pullZoneId);
      expect(updated.originUrl).toEqual("https://example.org");
      expect(updated.tier).toEqual("volume");
      expect(updated.tags).toEqual({ team: "web", env: "test" });

      const refetched = yield* core.getPullZone({ id: created.pullZoneId });
      expect(refetched.OriginUrl).toEqual("https://example.org");
      expect(refetched.OriginHostHeader).toEqual("www.example.org");
      expect(refetched.VerifyOriginSSL).toEqual(true);
      expect(refetched.OriginConnectTimeout).toEqual(5);
      expect(refetched.Type).toEqual(1);
      expect([
        refetched.EnableGeoZoneEU,
        refetched.EnableGeoZoneUS,
        refetched.EnableGeoZoneASIA,
        refetched.EnableGeoZoneSA,
        refetched.EnableGeoZoneAF,
      ]).toEqual([true, true, false, false, false]);
      expect(refetched.CacheControlMaxAgeOverride).toEqual(3600);
      expect(refetched.CacheControlPublicMaxAgeOverride).toEqual(60);
      expect(refetched.IgnoreQueryStrings).toEqual(false);
      expect([...(refetched.QueryStringVaryParameters ?? [])].sort()).toEqual(["lang", "v"]);
      expect(refetched.UseStaleWhileOffline).toEqual(true);
      expect(refetched.DisableCookies).toEqual(false);
      expect(refetched.EnableWebPVary).toEqual(true);
      expect([...(refetched.AllowedReferrers ?? [])].sort()).toEqual([
        "*.example.org",
        "example.org",
      ]);
      expect(refetched.BlockedReferrers).toEqual(["spam.example.net"]);
      expect(refetched.BlockedIps).toEqual(["203.0.113.7"]);
      expect(refetched.BlockedCountries).toEqual(["KP"]);
      expect(refetched.ZoneSecurityEnabled).toEqual(true);
      expect(refetched.BlockPostRequests).toEqual(true);
      expect(refetched.EnableAccessControlOriginHeader).toEqual(false);
      expect([...(refetched.AccessControlOriginHeaderExtensions ?? [])].sort()).toEqual([
        "css",
        "js",
      ]);
      expect(refetched.RequestLimit).toEqual(100);
      expect(refetched.ConnectionLimitPerIPCount).toEqual(20);
      expect(refetched.EnableLogging).toEqual(false);
      expect(refetched.LoggingIPAnonymizationEnabled).toEqual(false);
      expect(refetched.LogFormat).toEqual(0);
      expect(refetched.LogForwardingEnabled).toEqual(true);
      expect(refetched.LogForwardingHostname).toEqual("logs.example.org");
      expect(refetched.LogForwardingPort).toEqual(6514);
      expect(refetched.LogForwardingProtocol).toEqual(2);
      expect(
        refetched.LogForwardingToken ? Redacted.value(refetched.LogForwardingToken) : undefined,
      ).toEqual("forwarding-token");
      expect(yield* tagRecord(created.pullZoneId)).toEqual({ team: "web", env: "test" });

      // The changed props alone plan nothing more.
      const settled = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Site", configured);
        }),
      );
      expect(Object.values(settled.resources).map((node) => node.action)).toEqual(["noop"]);

      // Clearing the props restores bunny.net's defaults; one tag changes, one goes.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Site", {
            originUrl: "https://example.org",
            tags: { team: "platform" },
          });
        }),
      );
      expect(cleared.pullZoneId).toEqual(created.pullZoneId);
      expect(cleared.tier).toEqual("standard");
      expect(cleared.tags).toEqual({ team: "platform" });

      const defaults = yield* core.getPullZone({ id: created.pullZoneId });
      expect(defaults.OriginHostHeader ?? "").toEqual("");
      expect(defaults.VerifyOriginSSL).toEqual(false);
      expect(defaults.OriginConnectTimeout).toEqual(10);
      expect(defaults.Type).toEqual(0);
      expect(defaults.EnableGeoZoneASIA).toEqual(true);
      expect(defaults.CacheControlMaxAgeOverride).toEqual(-1);
      expect(defaults.IgnoreQueryStrings).toEqual(true);
      expect(defaults.QueryStringVaryParameters).toEqual([]);
      expect(defaults.DisableCookies).toEqual(true);
      expect(defaults.EnableWebPVary).toEqual(false);
      expect(defaults.AllowedReferrers).toEqual([]);
      expect(defaults.BlockedReferrers).toEqual([]);
      expect(defaults.BlockedIps).toEqual([]);
      expect(defaults.BlockedCountries).toEqual([]);
      expect(defaults.ZoneSecurityEnabled).toEqual(false);
      expect(defaults.EnableAccessControlOriginHeader).toEqual(true);
      expect(defaults.AccessControlOriginHeaderExtensions?.length).toEqual(16);
      expect(defaults.RequestLimit).toEqual(0);
      expect(defaults.EnableLogging).toEqual(true);
      expect(defaults.LogFormat).toEqual(1);
      expect(defaults.LogForwardingEnabled).toEqual(false);
      expect(yield* tagRecord(created.pullZoneId)).toEqual({ team: "platform" });

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Site", {
            originUrl: "https://example.org",
            tags: { team: "platform" },
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "serve a storage zone, then switch the origin to a URL in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const storage = yield* Bunny.Storage.StorageZone("Assets", {});
          const cdn = yield* Bunny.CDN.PullZone("AssetsCdn", {
            storageZoneId: storage.storageZoneId,
          });
          return { storage, cdn };
        }),
      );
      expect(first.cdn.storageZoneId).toEqual(first.storage.storageZoneId);
      expect(first.cdn.originUrl).toBeUndefined();

      const linked = yield* core.getPullZone({ id: first.cdn.pullZoneId });
      expect(linked.OriginType).toEqual(2);
      expect(linked.StorageZoneId).toEqual(first.storage.storageZoneId);

      // The storage zone stays deployed while the pull zone moves off it.
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const storage = yield* Bunny.Storage.StorageZone("Assets", {});
          const cdn = yield* Bunny.CDN.PullZone("AssetsCdn", {
            originUrl: "https://example.com",
          });
          return { storage, cdn };
        }),
      );
      expect(second.cdn.pullZoneId).toEqual(first.cdn.pullZoneId);
      expect(second.cdn.originUrl).toEqual("https://example.com");
      expect(second.cdn.storageZoneId).toBeUndefined();

      const moved = yield* core.getPullZone({ id: first.cdn.pullZoneId });
      expect(moved.OriginType).toEqual(0);
      expect(moved.OriginUrl).toEqual("https://example.com");

      // And back onto the storage zone.
      const third = yield* stack.deploy(
        Effect.gen(function* () {
          const storage = yield* Bunny.Storage.StorageZone("Assets", {});
          const cdn = yield* Bunny.CDN.PullZone("AssetsCdn", {
            storageZoneId: storage.storageZoneId,
          });
          return { storage, cdn };
        }),
      );
      expect(third.cdn.pullZoneId).toEqual(first.cdn.pullZoneId);
      expect(third.cdn.storageZoneId).toEqual(first.storage.storageZoneId);

      yield* stack.destroy();
      expect(yield* waitUntilGone(first.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the name changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Named", {
            name: nameOf(stack.stage, "before"),
            originUrl: "https://example.com",
          });
        }),
      );
      expect(first.name).toEqual(nameOf(stack.stage, "before"));

      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Named", {
            name: nameOf(stack.stage, "after"),
            originUrl: "https://example.com",
          });
        }),
      );
      expect(second.pullZoneId).not.toEqual(first.pullZoneId);
      expect(second.name).toEqual(nameOf(stack.stage, "after"));
      expect(second.hostname).toEqual(`${nameOf(stack.stage, "after")}.b-cdn.net`);
      expect(yield* waitUntilGone(first.pullZoneId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "refuse a pull zone without exactly one origin",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* Bunny.CDN.PullZone("NoOrigin", {});
          }),
        )
        .pipe(Effect.flip);
      expect(String(refused)).toContain("exactly one of");

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a pull zone that already exists is adopted only on request",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = nameOf(stack.stage, "foreign");

      // A zone this stack didn't create. A run interrupted before the
      // adopting deploy leaves it behind, so take over one that is there.
      const foreign = yield* core
        .addPullZone({ Name: name, OriginUrl: "https://example.com" })
        .pipe(
          Effect.catchTag("PullZoneNameTaken", () =>
            core.listPullZones.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter((zone) => zone.Name === name),
              Stream.runHead,
              Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
            ),
          ),
        );
      const foreignId = foreign?.Id ?? 0;

      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* Bunny.CDN.PullZone("Foreign", {
              name,
              originUrl: "https://example.org",
            });
          }),
        )
        .pipe(Effect.result);
      expect(Result.isFailure(refused)).toEqual(true);
      const untouched = yield* core.getPullZone({ id: foreignId });
      expect(untouched.OriginUrl).toEqual("https://example.com");

      // A lookup references the zone without managing it: an edge rule can
      // be added to it, and removing the rule leaves the zone.
      const rule = yield* stack.deploy(
        Effect.gen(function* () {
          const found = Bunny.CDN.PullZone.lookup({ name });
          return yield* Bunny.CDN.EdgeRule("ViaLookup", {
            pullZoneId: found.pullZoneId,
            actionType: "forceSsl",
            triggers: [{ type: "url", patternMatches: ["*"] }],
          });
        }),
      );
      expect(rule.pullZoneId).toEqual(foreignId);
      const withRule = yield* core.getPullZone({ id: foreignId });
      expect(withRule.EdgeRules?.map((item) => item.Guid)).toEqual([rule.edgeRuleId]);

      // Adopting takes the zone over, and syncs it to the props.
      const adopted = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.CDN.PullZone("Foreign", {
            name,
            originUrl: "https://example.org",
          }).pipe(adopt(true));
        }),
      );
      expect(adopted.pullZoneId).toEqual(foreignId);
      expect(adopted.originUrl).toEqual("https://example.org");
      const taken = yield* core.getPullZone({ id: foreignId });
      expect(taken.OriginUrl).toEqual("https://example.org");
      expect(taken.EdgeRules).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(foreignId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
