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

const zoneOf = (shieldZoneId: number) =>
  shield.getShieldZoneConfiguration({ shieldZoneId }).pipe(Effect.map((zone) => zone.data));

/**
 * What is left of a Shield zone once its resource is destroyed. bunny.net has
 * no call that deletes one: it purges the zone some minutes after its pull
 * zone is gone, so right after a destroy it is either gone or switched off.
 */
const protectionOf = (shieldZoneId: number) =>
  shield.getShieldZoneConfiguration({ shieldZoneId }).pipe(
    Effect.map((zone) => (zone.data?.wafEnabled ? ("on" as const) : ("off" as const))),
    Effect.catchTag("ShieldZoneNotFound", () => Effect.succeed("gone" as const)),
  );

const engineVariable = (zone: shield.ShieldZoneResponse | undefined, name: string) =>
  zone?.wafEngineConfig?.find((entry) => entry.name === name)?.valueEncoded;

const botsOf = (shieldZoneId: number) =>
  shield.listBotCategorizations({ shieldZoneId }).pipe(
    Effect.map((listed) => ({
      seo: listed.categories?.find((group) => group.category === 1)?.categoryAction,
      ahrefsbot: listed.categories
        ?.flatMap((group) => group.bots ?? [])
        .find((bot) => bot.userAgentMatch === "ahrefsbot")?.action,
    })),
  );

test.provider(
  "create a Shield zone, update each aspect, and destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          return { cdn, zone };
        }),
      );
      const shieldZoneId = created.zone.shieldZoneId;
      expect(created.zone.pullZoneId).toEqual(created.cdn.pullZoneId);
      expect(created.zone.plan).toEqual("basic");
      expect(created.zone.wafEnabled).toEqual(true);
      expect(created.zone.rateLimitRulesLimit).toEqual(2);

      const byPullZone = yield* shield.getShieldZoneConfigurationByPullZone({
        pullZoneId: created.cdn.pullZoneId,
      });
      expect(byPullZone.data?.shieldZoneId).toEqual(shieldZoneId);
      expect(byPullZone.data?.planType).toEqual(0);
      expect(byPullZone.data?.wafEnabled).toEqual(true);
      // A new zone starts in learning mode with nothing else declared.
      expect(byPullZone.data?.learningMode).toEqual(true);
      expect(byPullZone.data?.wafProfileId ?? undefined).toEqual(undefined);

      // Every aspect the Basic plan has, changed in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", {
            pullZoneId: cdn.pullZoneId,
            learningMode: false,
            waf: {
              executionMode: "block",
              profileId: 1,
              disabledRules: ["941180", "920100"],
              logOnlyRules: ["920120"],
              requestHeaderLogging: false,
              requestBodyLogging: true,
              ignoredRequestHeaders: ["Cookie", "Authorization"],
              requestBodyLimitAction: "block",
              responseBodyLimitAction: "log",
              engineConfig: { blocking_paranoia_level: "2", detection_paranoia_level: "2" },
            },
            ddos: { sensitivity: "challenge", challengeWindow: 1800 },
            uploadScanning: { enabled: true },
            verifiedBots: { categories: { seo: "allow" }, bots: { ahrefsbot: "block" } },
          });
          return { cdn, zone };
        }),
      );
      expect(updated.zone.shieldZoneId).toEqual(shieldZoneId);
      expect(updated.zone.learningMode).toEqual(false);
      expect(updated.zone.wafExecutionMode).toEqual("block");
      expect(updated.zone.wafProfileId).toEqual(1);
      expect(updated.zone.ddosSensitivity).toEqual("challenge");

      const changed = yield* zoneOf(shieldZoneId);
      expect(changed?.learningMode).toEqual(false);
      expect(changed?.wafEnabled).toEqual(true);
      expect(changed?.wafExecutionMode).toEqual(1);
      expect(changed?.wafProfileId).toEqual(1);
      // The profile's own disabled rules were replaced by the declared ones.
      expect([...(changed?.wafDisabledRules ?? [])].sort()).toEqual(["920100", "941180"]);
      expect(changed?.wafLogOnlyRules).toEqual(["920120"]);
      expect(changed?.wafRequestHeaderLoggingEnabled).toEqual(false);
      expect(changed?.requestBodyLoggingEnabled).toEqual(true);
      expect([...(changed?.wafRequestIgnoredHeaders ?? [])].sort()).toEqual([
        "Authorization",
        "Cookie",
      ]);
      expect(changed?.wafRequestBodyLimitAction).toEqual(0);
      expect(changed?.wafResponseBodyLimitAction).toEqual(1);
      expect(engineVariable(changed, "blocking_paranoia_level")).toEqual("2");
      expect(engineVariable(changed, "detection_paranoia_level")).toEqual("2");
      expect(changed?.dDoSShieldSensitivity).toEqual(4);
      expect(changed?.dDoSChallengeWindow).toEqual(1800);
      expect((yield* shield.getUploadScanning({ shieldZoneId })).data?.isEnabled).toEqual(true);
      expect(yield* botsOf(shieldZoneId)).toEqual({ seo: 2, ahrefsbot: 1 });

      // Change them again; a dropped engine variable goes back to its default,
      // and settings no longer declared keep their value.
      const program = Effect.gen(function* () {
        const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
        const zone = yield* Bunny.Shield.Zone("Shield", {
          pullZoneId: cdn.pullZoneId,
          waf: {
            executionMode: "log",
            disabledRules: [],
            engineConfig: { blocking_paranoia_level: "3" },
          },
          ddos: { sensitivity: "low" },
          uploadScanning: { enabled: false },
          verifiedBots: { categories: { seo: "none" }, bots: { ahrefsbot: "ignore" } },
        });
        return { cdn, zone };
      });
      const again = yield* stack.deploy(program);
      expect(again.zone.shieldZoneId).toEqual(shieldZoneId);
      expect(again.zone.wafExecutionMode).toEqual("log");
      expect(again.zone.ddosSensitivity).toEqual("low");

      const settled = yield* zoneOf(shieldZoneId);
      expect(settled?.wafExecutionMode).toEqual(0);
      expect(settled?.wafDisabledRules).toEqual([]);
      expect(engineVariable(settled, "blocking_paranoia_level")).toEqual("3");
      expect(engineVariable(settled, "detection_paranoia_level")).toEqual("1");
      expect(settled?.dDoSShieldSensitivity).toEqual(1);
      // Not declared any more, so left as they were.
      expect(settled?.wafProfileId).toEqual(1);
      expect(settled?.wafLogOnlyRules).toEqual(["920120"]);
      expect(settled?.dDoSChallengeWindow).toEqual(1800);
      expect(settled?.learningMode).toEqual(false);
      expect((yield* shield.getUploadScanning({ shieldZoneId })).data?.isEnabled).toEqual(false);
      expect(yield* botsOf(shieldZoneId)).toEqual({ seo: 0, ahrefsbot: 3 });

      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // Destroy only the Shield zone's resource: the pull zone stays, and the
      // zone bunny.net can't delete is switched off.
      yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          return { cdn };
        }),
      );
      expect(yield* protectionOf(shieldZoneId)).toEqual("off");

      // Declared again, the pull zone's Shield zone is taken over and switched on.
      const readopted = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId });
          return { cdn, zone };
        }),
      );
      expect(readopted.zone.shieldZoneId).toEqual(shieldZoneId);
      expect(yield* protectionOf(shieldZoneId)).toEqual("on");

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
      expect(yield* protectionOf(shieldZoneId)).not.toEqual("on");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the Shield zone moves to another pull zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both pull zones stay deployed while the Shield zone moves between them.
      const program = (target: "a" | "b") =>
        Effect.gen(function* () {
          const a = yield* Bunny.CDN.PullZone("A", { originUrl: "https://example.com" });
          const b = yield* Bunny.CDN.PullZone("B", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", {
            pullZoneId: target === "a" ? a.pullZoneId : b.pullZoneId,
            ddos: { sensitivity: "medium" },
          });
          return { a, b, zone };
        });

      const first = yield* stack.deploy(program("a"));
      expect(first.zone.pullZoneId).toEqual(first.a.pullZoneId);
      expect((yield* zoneOf(first.zone.shieldZoneId))?.dDoSShieldSensitivity).toEqual(2);

      const second = yield* stack.deploy(program("b"));
      expect(second.zone.pullZoneId).toEqual(first.b.pullZoneId);
      expect(second.zone.shieldZoneId).not.toEqual(first.zone.shieldZoneId);
      const moved = yield* shield.getShieldZoneConfigurationByPullZone({
        pullZoneId: first.b.pullZoneId,
      });
      expect(moved.data?.shieldZoneId).toEqual(second.zone.shieldZoneId);
      expect(moved.data?.dDoSShieldSensitivity).toEqual(2);
      // The first pull zone keeps its Shield zone, switched off.
      expect(yield* protectionOf(first.zone.shieldZoneId)).toEqual("off");

      yield* stack.destroy();
      expect(yield* waitUntilGone(first.a.pullZoneId)).toEqual("gone");
      expect(yield* waitUntilGone(first.b.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

// What the free Basic plan refuses, each as its typed tag. These prove the
// gate of the lifecycle below, at no cost.
test.provider(
  "the Basic plan refuses bot detection, API Guardian, curated lists and custom pages",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: Omit<Bunny.Shield.ZoneProps, "pullZoneId">) =>
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", { pullZoneId: cdn.pullZoneId, ...props });
          return { cdn, zone };
        });
      const deployed = yield* stack.deploy(program({}));
      const shieldZoneId = deployed.zone.shieldZoneId;
      expect(deployed.zone.plan).toEqual("basic");

      const botDetection = yield* shield.getCurrentBotDetection({ shieldZoneId }).pipe(Effect.flip);
      expect(botDetection._tag).toEqual("BotDetectionPlanRequired");
      const botUpdate = yield* shield
        .updateBotDetection({ shieldZoneId, executionMode: 0 })
        .pipe(Effect.flip);
      expect(botUpdate._tag).toEqual("BotDetectionPlanRequired");

      const guardian = yield* shield.getAPIGuardian({ shieldZoneId }).pipe(Effect.flip);
      expect(guardian._tag).toEqual("ApiGuardianNotConfigured");
      const guardianUpdate = yield* shield
        .updateAPIGuardianConfiguration({ shieldZoneId, isEnabled: true })
        .pipe(Effect.flip);
      expect(guardianUpdate._tag).toEqual("ApiGuardianPlanRequired");
      const specUpload = yield* shield
        .uploadOpenAPISpecification({ shieldZoneId, content: "openapi: 3.0.3" })
        .pipe(Effect.flip);
      expect(specUpload._tag).toEqual("ApiGuardianPlanRequired");

      const lists = yield* shield.getAccessLists({ shieldZoneId });
      const tor = lists.managedLists?.find((list) => list.name === "TOR Exit Nodes");
      expect(tor?.isEnabled).toEqual(false);
      const curated = yield* shield
        .updateAccessListConfiguration({
          shieldZoneId,
          id: tor?.configurationId ?? 0,
          isEnabled: true,
          action: 3,
        })
        .pipe(Effect.flip);
      expect(curated._tag).toEqual("AccessListNotAvailable");

      const page = yield* shield
        .getCustomResponsePage({ shieldZoneId, pageType: "block" })
        .pipe(Effect.flip);
      expect(page._tag).toEqual("CustomResponsePagePlanRequired");

      // The resource surfaces each: the deploy fails, naming the plan.
      const bots = yield* stack
        .deploy(program({ botDetection: { executionMode: "challenge" } }))
        .pipe(Effect.flip);
      expect(String(bots)).toContain("Bot Detection");
      const api = yield* stack
        .deploy(program({ apiGuardian: { enabled: true } }))
        .pipe(Effect.flip);
      expect(String(api)).toContain("API Guardian");
      const list = yield* stack
        .deploy(program({ accessLists: { "TOR Exit Nodes": { action: "challenge" } } }))
        .pipe(Effect.flip);
      expect(String(list)).toContain("Curated Threat List");
      // bunny.net accepts this one and ignores it; the resource notices.
      const whitelabel = yield* stack
        .deploy(program({ whitelabelResponsePages: true }))
        .pipe(Effect.flip);
      expect(String(whitelabel)).toContain("whitelabelResponsePages");
      const unknown = yield* stack
        .deploy(program({ verifiedBots: { bots: { "no-such-bot": "block" } } }))
        .pipe(Effect.flip);
      expect(String(unknown)).toContain('no verified bot "no-such-bot"');

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

const openApiSpec = `openapi: 3.0.3
info:
  title: Orders
  version: "1.0.0"
paths:
  /orders:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [sku]
              properties:
                sku:
                  type: string
      responses:
        "201":
          description: Created
`;

// Bot detection, the curated access lists, API Guardian and white-label
// pages need the Advanced Shield plan, which bunny.net bills per zone and
// month. Set BUNNY_TEST_SHIELD_ADVANCED=1 on an account that may be billed
// for it; the test puts its zone on `advanced` and destroys it.
test.provider.skipIf(!process.env.BUNNY_TEST_SHIELD_ADVANCED)(
  "the Advanced plan: bot detection, curated lists, API Guardian",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (step: "first" | "second") =>
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const zone = yield* Bunny.Shield.Zone("Shield", {
            pullZoneId: cdn.pullZoneId,
            plan: "advanced",
            whitelabelResponsePages: step === "first",
            botDetection: {
              executionMode: step === "first" ? "log" : "challenge",
              requestIntegrity: step === "first" ? "low" : "high",
              ipAddress: "medium",
              browserFingerprint: { sensitivity: "medium", aggression: "low" },
            },
            accessLists:
              step === "first"
                ? {
                    "TOR Exit Nodes": { action: "challenge" },
                    "FireHOL L1": { action: "block" },
                  }
                : { "TOR Exit Nodes": { action: "block" } },
            apiGuardian: {
              enabled: true,
              executionMode: step === "first" ? "log" : "block",
              unmatchedPathAction: "log",
              openApiSpec,
              endpoints: [
                {
                  method: "POST",
                  path: "/orders",
                  validateRequestBody: step === "second",
                  rateLimit: { type: "ip", requestCount: 20, timeframe: 60 },
                },
              ],
            },
          });
          return { cdn, zone };
        });

      const created = yield* stack.deploy(program("first"));
      const shieldZoneId = created.zone.shieldZoneId;
      expect(created.zone.plan).toEqual("advanced");
      expect(created.zone.apiGuardianSpecHash).toMatch(/^[0-9a-f]{64}$/);
      expect((yield* zoneOf(shieldZoneId))?.whitelabelResponsePages).toEqual(true);
      const bots = yield* shield.getCurrentBotDetection({ shieldZoneId });
      expect(bots.data?.executionMode).toEqual(0);
      expect(bots.data?.requestIntegrity.sensitivity).toEqual(1);
      const managed = (yield* shield.getAccessLists({ shieldZoneId })).managedLists ?? [];
      expect(
        managed.filter((list) => list.isEnabled).map((list) => [list.name, list.action]),
      ).toEqual([
        ["TOR Exit Nodes", 3],
        ["FireHOL L1", 2],
      ]);
      const guardian = yield* shield.getAPIGuardian({ shieldZoneId });
      expect(guardian.data?.configuration.isEnabled).toEqual(true);
      expect(guardian.data?.configuration.executionMode).toEqual(0);
      expect(guardian.data?.endpoints?.[0]?.rateLimitingRequestCount).toEqual(20);

      const updated = yield* stack.deploy(program("second"));
      expect(updated.zone.shieldZoneId).toEqual(shieldZoneId);
      expect(updated.zone.apiGuardianSpecHash).toEqual(created.zone.apiGuardianSpecHash);
      expect((yield* zoneOf(shieldZoneId))?.whitelabelResponsePages).toEqual(false);
      const botsAfter = yield* shield.getCurrentBotDetection({ shieldZoneId });
      expect(botsAfter.data?.executionMode).toEqual(1);
      expect(botsAfter.data?.requestIntegrity.sensitivity).toEqual(3);
      const managedAfter = (yield* shield.getAccessLists({ shieldZoneId })).managedLists ?? [];
      // The list dropped from the props is switched off.
      expect(
        managedAfter.filter((list) => list.isEnabled).map((list) => [list.name, list.action]),
      ).toEqual([["TOR Exit Nodes", 2]]);
      const guardianAfter = yield* shield.getAPIGuardian({ shieldZoneId });
      expect(guardianAfter.data?.configuration.executionMode).toEqual(1);
      expect(guardianAfter.data?.endpoints?.[0]?.validateRequestBodySchema).toEqual(true);

      const plan = yield* stack.plan(program("second"));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // Destroying only the Shield zone's resource stops the billing.
      yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          return { cdn };
        }),
      );
      expect((yield* zoneOf(shieldZoneId))?.planType).toEqual(0);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
