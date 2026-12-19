import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as shield from "@distilled.cloud/bunny/shield";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import ShieldAdvancedWorker, { openApiSpec, Zone } from "./fixtures/advanced-worker.ts";
import { AdvancedSite, advancedZone } from "./fixtures/advanced-zone.ts";

// The paid parts of Shield: custom WAF rules, bot detection, curated access
// lists, API Guardian, scanning modes, response pages, long rate limit
// windows, several access lists, and the reads the Basic plan refuses or
// answers empty. Gated behind BUNNY_TEST_SHIELD_ADVANCED=1 because it costs
// money, though little:
//
// - bunny.net bills the Advanced plan at $9.50 per zone and calendar month,
//   by the second the zone is on it (the first charge after an upgrade was
//   451 s of a 31-day month, to the last digit; 2026-12-19). Nothing is
//   charged at the upgrade and a zone back on Basic stops costing.
// - So every case has a pull zone and a Shield zone of its own
//   (`fixtures/advanced-zone.ts`), named by the engine from the stack and
//   stage, created on `advanced` by the case and destroyed with it: the
//   Shield zone's delete puts it back on `basic`, and deleting the pull zone
//   removes it. Six zones for about a minute each are $0.002 a run.
// - A case that fails or times out is destroyed by the harness. A run killed
//   before that leaves its zones on Advanced ($0.31 a day each) until the
//   next run, whose cases each start with `stack.destroy()`.

// The bindings cases host their reads on a Cloudflare Worker.
const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test } = Test.make({ providers, state: Alchemy.localState() });

const tags = ["provider:bunny", "provider:bunny:shield", "live"];
const options = { timeout: 120_000 } as const;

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

const pageOf = (shieldZoneId: number, pageType: string) =>
  shield.getCustomResponsePage({ shieldZoneId, pageType }).pipe(
    Effect.map((html): string | undefined => html),
    Effect.catchTag("CustomResponsePageNotFound", () => Effect.succeed(undefined)),
  );

/** A curated list's switch and action, by the name the dashboard shows. */
const curatedOf = (shieldZoneId: number) =>
  shield.getAccessLists({ shieldZoneId }).pipe(
    Effect.map((lists) => (name: string) => {
      const list = lists.managedLists?.find((entry) => entry.name === name);
      return [list?.isEnabled, list?.action];
    }),
  );

const ordersOf = (shieldZoneId: number) =>
  shield.getAPIGuardian({ shieldZoneId }).pipe(
    Effect.map((guardian) => ({
      configuration: guardian.data?.configuration,
      orders: guardian.data?.endpoints?.find(
        (endpoint) => endpoint.requestMethod === "POST" && endpoint.requestPath === "/orders",
      ),
    })),
  );

const ruleStatus = (id: number) =>
  shield.getCustomWAFRule({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("CustomWafRuleNotFound", () => Effect.succeed("gone" as const)),
  );

const rateLimitStatus = (id: number) =>
  shield.getRateLimit({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("RateLimitNotFound", () => Effect.succeed("gone" as const)),
  );

const listStatus = (shieldZoneId: number, id: number) =>
  shield.getCustomAccessList({ shieldZoneId, id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("AccessListNotFound", () => Effect.succeed("gone" as const)),
  );

// Everything the Advanced cases switch on, switched off again.
const restored: Omit<Bunny.Shield.ZoneProps, "pullZoneId" | "plan"> = {
  whitelabelResponsePages: false,
  waf: { realtimeThreatIntelligence: false },
  botDetection: {
    executionMode: "log",
    requestIntegrity: "off",
    ipAddress: "off",
    browserFingerprint: { sensitivity: "off", aggression: "low" },
  },
  uploadScanning: { enabled: false, csamMode: "disabled", antivirusMode: "disabled" },
  accessLists: {
    "TOR Exit Nodes": { action: "log", enabled: false },
    "FireHOL L1": { action: "log", enabled: false },
  },
  apiGuardian: { enabled: false, executionMode: "log" },
};

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
const call = (url: string, route: string, params: Record<string, string | number> = {}) => {
  const query = new URLSearchParams(
    Object.entries(params).map(([name, value]) => [name, String(value)]),
  ).toString();
  return HttpClient.get(`${url}${route}?${query}`).pipe(
    Effect.timeout("30 seconds"),
    Effect.flatMap((response) => response.json),
    Effect.map((body) => body as Body),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
  );
};

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

const EXPORT_HEADER =
  "timestamp,guid,key,feature,ruleId,action,method,country,asn,ip,url,ja4,ua,requestId";

/** The Worker with its Advanced zone, which records what API Guardian sees. */
const bindingsProgram = Effect.gen(function* () {
  const worker = yield* ShieldAdvancedWorker;
  const zone = yield* Zone;
  const cdn = yield* AdvancedSite;
  return { url: worker.url.as<string>(), zone, site: cdn.url };
});

const adminRule: Record<"first" | "second", Omit<Bunny.Shield.WafRuleProps, "shieldZoneId">> = {
  first: {
    description: "admin area",
    action: "block",
    conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/admin" }],
  },
  second: {
    name: "Admin from office",
    action: "log",
    severity: "critical",
    transformations: ["lowercase", "normalizePath"],
    conditions: [
      { variable: "requestUri", operator: "beginsWith", value: "/admin" },
      { variable: "remoteAddr", operator: "ipMatch", value: "203.0.113.0/24", negate: true },
    ],
  },
};

describe.skipIf(!process.env.BUNNY_TEST_SHIELD_ADVANCED)(
  "Bunny.Shield on the Advanced plan",
  { tags },
  () => {
    test.provider(
      "the zone: plan, bot detection, curated lists, API Guardian, scanning modes, response pages",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (step: "first" | "second") =>
            advancedZone({
              whitelabelResponsePages: step === "first",
              waf: { realtimeThreatIntelligence: step === "first" },
              botDetection: {
                executionMode: step === "first" ? "log" : "challenge",
                requestIntegrity: step === "first" ? "low" : "high",
                ipAddress: "medium",
                browserFingerprint: {
                  sensitivity: "medium",
                  aggression: step === "first" ? "low" : "high",
                },
              },
              uploadScanning: {
                enabled: true,
                csamMode: step === "first" ? "block" : "disabled",
                antivirusMode: step === "first" ? "log" : "block",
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
                bodyLimitAction: step === "first" ? "log" : "block",
                unmatchedPathAction: "log",
                openApiSpec,
                endpoints: [
                  {
                    method: "POST",
                    path: "/orders",
                    enabled: true,
                    validateRequestBody: step === "second",
                    validateAuthorization: false,
                    detectXss: step === "second",
                    detectSqli: true,
                    rateLimit:
                      step === "first"
                        ? { type: "ip", requestCount: 20, timeframe: 60 }
                        : { type: "global", requestCount: 500, timeframe: 3600 },
                  },
                ],
              },
              responsePages:
                step === "first"
                  ? { block: "<h1>Blocked</h1>", rateLimit: "<h1>Slow down</h1>" }
                  : { block: "<h1>Access restricted</h1>", challenge: "<h1>One moment</h1>" },
            });

          const created = yield* stack.deploy(program("first"));
          const shieldZoneId = created.shieldZoneId;
          expect(created.plan).toEqual("advanced");
          // What the plan raises (Basic: 2, 0, 5).
          expect(created.rateLimitRulesLimit).toEqual(10);
          expect(created.customWafRulesLimit).toEqual(10);
          expect(created.ruleConditionsLimit).toEqual(10);
          expect(created.apiGuardianSpecHash).toMatch(/^[0-9a-f]{64}$/);
          expect(created.responsePages).toEqual(["block", "rateLimit"]);

          const zone = yield* zoneOf(shieldZoneId);
          expect(zone?.planType).toEqual(1);
          expect(zone?.whitelabelResponsePages).toEqual(true);
          expect(zone?.wafRealtimeThreatIntelligenceEnabled).toEqual(true);
          const bots = yield* shield.getCurrentBotDetection({ shieldZoneId });
          expect(bots.data?.executionMode).toEqual(0);
          expect(bots.data?.requestIntegrity.sensitivity).toEqual(1);
          expect(bots.data?.ipAddress.sensitivity).toEqual(2);
          expect(bots.data?.browserFingerprint.sensitivity).toEqual(2);
          expect(bots.data?.browserFingerprint.aggression).toEqual(1);
          const scanning = yield* shield.getUploadScanning({ shieldZoneId });
          expect(scanning.data?.isEnabled).toEqual(true);
          expect(scanning.data?.csamScanningMode).toEqual(2);
          expect(scanning.data?.antivirusScanningMode).toEqual(1);
          const curated = yield* curatedOf(shieldZoneId);
          expect(curated("TOR Exit Nodes")).toEqual([true, 3]);
          expect(curated("FireHOL L1")).toEqual([true, 2]);
          const guardian = yield* ordersOf(shieldZoneId);
          expect(guardian.configuration?.isEnabled).toEqual(true);
          expect(guardian.configuration?.executionMode).toEqual(0);
          expect(guardian.configuration?.bodyLimitAction).toEqual(1);
          expect(guardian.configuration?.unmatchedPathAction).toEqual(1);
          expect(guardian.orders?.isEnabled).toEqual(true);
          expect(guardian.orders?.validateRequestBodySchema).toEqual(false);
          expect(guardian.orders?.validateAuthorization).toEqual(false);
          expect(guardian.orders?.detectParameterXss).toEqual(false);
          expect(guardian.orders?.detectParameterSqli).toEqual(true);
          expect(guardian.orders?.rateLimitingEnabled).toEqual(true);
          expect(guardian.orders?.rateLimitingType).toEqual("IP");
          expect(guardian.orders?.rateLimitingRequestCount).toEqual(20);
          expect(guardian.orders?.rateLimitingTimeframe).toEqual(60);
          expect(yield* pageOf(shieldZoneId, "block")).toEqual("<h1>Blocked</h1>");
          expect(yield* pageOf(shieldZoneId, "ratelimit")).toEqual("<h1>Slow down</h1>");
          expect(yield* pageOf(shieldZoneId, "challenge")).toEqual(undefined);

          // The plan names the response page the update deletes.
          const dropPlan = yield* stack.plan(program("second"));
          const dropNode = dropPlan.resources.ShieldAdvancedZone;
          expect(dropNode?.action).toEqual("update");
          expect(dropNode?.action === "update" ? dropNode.deletes : undefined).toEqual([
            { name: "response page rateLimit", type: "Bunny.Shield.ResponsePage" },
          ]);

          // Every one of them changed in place.
          const updated = yield* stack.deploy(program("second"));
          expect(updated.shieldZoneId).toEqual(shieldZoneId);
          // The same specification is not uploaded again.
          expect(updated.apiGuardianSpecHash).toEqual(created.apiGuardianSpecHash);
          expect(updated.responsePages).toEqual(["block", "challenge"]);

          const zoneAfter = yield* zoneOf(shieldZoneId);
          expect(zoneAfter?.whitelabelResponsePages).toEqual(false);
          expect(zoneAfter?.wafRealtimeThreatIntelligenceEnabled).toEqual(false);
          const botsAfter = yield* shield.getCurrentBotDetection({ shieldZoneId });
          expect(botsAfter.data?.executionMode).toEqual(1);
          expect(botsAfter.data?.requestIntegrity.sensitivity).toEqual(3);
          expect(botsAfter.data?.browserFingerprint.aggression).toEqual(3);
          const scanningAfter = yield* shield.getUploadScanning({ shieldZoneId });
          expect(scanningAfter.data?.csamScanningMode).toEqual(0);
          expect(scanningAfter.data?.antivirusScanningMode).toEqual(2);
          const curatedAfter = yield* curatedOf(shieldZoneId);
          expect(curatedAfter("TOR Exit Nodes")).toEqual([true, 2]);
          // The list dropped from the props is switched off.
          expect(curatedAfter("FireHOL L1")[0]).toEqual(false);
          const guardianAfter = yield* ordersOf(shieldZoneId);
          expect(guardianAfter.configuration?.executionMode).toEqual(1);
          expect(guardianAfter.configuration?.bodyLimitAction).toEqual(0);
          expect(guardianAfter.orders?.apiGuardianEndpointId).toEqual(
            guardian.orders?.apiGuardianEndpointId,
          );
          expect(guardianAfter.orders?.validateRequestBodySchema).toEqual(true);
          expect(guardianAfter.orders?.detectParameterXss).toEqual(true);
          expect(guardianAfter.orders?.rateLimitingType).toEqual("Global");
          expect(guardianAfter.orders?.rateLimitingRequestCount).toEqual(500);
          expect(guardianAfter.orders?.rateLimitingTimeframe).toEqual(3600);
          expect(yield* pageOf(shieldZoneId, "block")).toEqual("<h1>Access restricted</h1>");
          expect(yield* pageOf(shieldZoneId, "challenge")).toEqual("<h1>One moment</h1>");
          // The page dropped from the props is deleted.
          expect(yield* pageOf(shieldZoneId, "ratelimit")).toEqual(undefined);

          const plan = yield* stack.plan(program("second"));
          expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
            "noop",
            "noop",
          ]);

          // What Advanced still does not include: bunny.net answers 200 and
          // keeps its value, or refuses with a typed plan error.
          const complex = yield* stack
            .deploy(
              advancedZone({ botDetection: { browserFingerprint: { complexEnabled: true } } }),
            )
            .pipe(Effect.flip);
          expect(String(complex)).toContain("botDetection.browserFingerprint.complexEnabled");
          const csamLog = yield* stack
            .deploy(advancedZone({ uploadScanning: { csamMode: "log" } }))
            .pipe(Effect.flip);
          expect(String(csamLog)).toContain("uploadScanning.csamScanningMode");
          const business = yield* stack
            .deploy(advancedZone({ accessLists: { "FireHOL L2": { action: "block" } } }))
            .pipe(Effect.flip);
          expect(String(business)).toContain("Curated Threat List");
          const badSpec = yield* shield
            .updateOpenAPISpecification({ shieldZoneId, content: "hello: world" })
            .pipe(Effect.flip);
          expect(badSpec._tag).toEqual("OpenApiSpecificationInvalid");
          const again = yield* shield
            .uploadOpenAPISpecification({ shieldZoneId, content: openApiSpec })
            .pipe(Effect.flip);
          expect(again._tag).toEqual("OpenApiSpecificationAlreadyExists");
          const noEndpoint = yield* shield
            .updateAPIGuardianEndpoint({ shieldZoneId, endpointId: 999_999_999, isEnabled: true })
            .pipe(Effect.flip);
          expect(noEndpoint._tag).toEqual("ApiGuardianEndpointNotFound");

          // Switch it all off; the pages no longer declared are deleted.
          const off = yield* stack.deploy(advancedZone(restored));
          expect(off.responsePages).toEqual([]);
          expect(yield* pageOf(shieldZoneId, "block")).toEqual(undefined);
          expect(yield* pageOf(shieldZoneId, "challenge")).toEqual(undefined);
          expect((yield* curatedOf(shieldZoneId))("TOR Exit Nodes")[0]).toEqual(false);
          expect((yield* ordersOf(shieldZoneId)).configuration?.isEnabled).toEqual(false);
          expect((yield* shield.getUploadScanning({ shieldZoneId })).data?.isEnabled).toEqual(
            false,
          );
          expect((yield* zoneOf(shieldZoneId))?.whitelabelResponsePages).toEqual(false);

          // The Shield zone goes with its pull zone.
          yield* stack.destroy();
          expect(yield* waitUntilGone(off.pullZoneId)).toEqual("gone");
        }),
      { ...options, timeout: 240_000 },
    );

    test.provider(
      "custom WAF rules: every variable, operator and transformation, updated and deleted",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (step: "first" | "second") =>
            Effect.gen(function* () {
              const zone = yield* advancedZone();
              const admin = yield* Bunny.Shield.WafRule("BlockAdmin", {
                shieldZoneId: zone.shieldZoneId,
                ...adminRule[step],
              });
              // The ten conditions the plan allows, over the variables and
              // operators the Basic plan refuses too.
              const wide = yield* Bunny.Shield.WafRule("Wide", {
                shieldZoneId: zone.shieldZoneId,
                action: step === "first" ? "challenge" : "bypass",
                severity: "warning",
                transformations: [
                  "urlDecodeUni",
                  "htmlEntityDecode",
                  "jsDecode",
                  "cssDecode",
                  "removeNulls",
                  "compressWhitespace",
                  "cmdLine",
                  "replaceComments",
                  "utf8ToUnicode",
                ],
                conditions: [
                  { variable: "geo", variableKey: "COUNTRY_CODE", operator: "strEq", value: "DE" },
                  { variable: "requestBody", operator: "detectSqli" },
                  { variable: "args", operator: "detectXss" },
                  {
                    variable: "requestHeaders",
                    variableKey: "User-Agent",
                    operator: "rx",
                    value: "^curl/",
                  },
                  { variable: "requestMethod", operator: "within", value: "POST PUT PATCH" },
                  { variable: "argsCombinedSize", operator: "gt", value: "1024" },
                  { variable: "requestCookiesNames", operator: "contains", value: "session" },
                  { variable: "fingerprint", operator: "strMatch", value: "t13d" },
                  { variable: "verifiedBotCategory", operator: "eq", value: "1", negate: true },
                  { variable: "queryString", operator: "endsWith", value: "debug" },
                ],
              });
              return { zone, admin, wide };
            });

          const created = yield* stack.deploy(program("first"));
          const shieldZoneId = created.zone.shieldZoneId;
          expect(created.zone.plan).toEqual("advanced");
          expect(created.admin.shieldZoneId).toEqual(shieldZoneId);
          expect(created.admin.action).toEqual("block");
          expect(created.wide.action).toEqual("challenge");

          const initial = yield* shield.getCustomWAFRule({ id: created.admin.wafRuleId });
          expect(initial.shieldZoneId).toEqual(shieldZoneId);
          expect(initial.ruleName).toEqual(created.admin.name);
          expect(initial.ruleDescription).toEqual("admin area");
          expect(initial.ruleConfiguration?.actionType).toEqual(1);
          expect(initial.ruleConfiguration?.variableTypes).toEqual({ REQUEST_URI: "" });
          expect(initial.ruleConfiguration?.operatorType).toEqual(0);
          expect(initial.ruleConfiguration?.value).toEqual("/admin");

          const wide = yield* shield.getCustomWAFRule({ id: created.wide.wafRuleId });
          expect(wide.ruleConfiguration?.actionType).toEqual(3);
          expect(wide.ruleConfiguration?.severityType).toEqual(1);
          expect(wide.ruleConfiguration?.transformationTypes).toEqual([
            20, 5, 6, 3, 15, 2, 1, 17, 21,
          ]);
          expect(wide.ruleConfiguration?.variableTypes).toEqual({ GEO: "COUNTRY_CODE" });
          expect(wide.ruleConfiguration?.operatorType).toEqual(15);
          expect(
            wide.ruleConfiguration?.chainedRuleConditions?.map((condition) => [
              condition.variableTypes,
              condition.operatorType,
              condition.value,
              condition.isNegated,
            ]),
          ).toEqual([
            [{ REQUEST_BODY: "" }, 17, "", false],
            [{ ARGS: "" }, 18, "", false],
            [{ REQUEST_HEADERS: "User-Agent" }, 14, "^curl/", false],
            [{ REQUEST_METHOD: "" }, 12, "POST PUT PATCH", false],
            [{ ARGS_COMBINED_SIZE: "" }, 7, "1024", false],
            [{ REQUEST_COOKIES_NAMES: "" }, 2, "session", false],
            [{ FINGERPRINT: "" }, 4, "t13d", false],
            [{ VERIFIED_BOT_CATEGORY: "" }, 5, "1", true],
            [{ QUERY_STRING: "" }, 1, "debug", false],
          ]);

          // Change every mutable prop in place.
          const updated = yield* stack.deploy(program("second"));
          expect(updated.admin.wafRuleId).toEqual(created.admin.wafRuleId);
          expect(updated.admin.name).toEqual("Admin from office");
          expect(updated.admin.action).toEqual("log");
          expect(updated.wide.wafRuleId).toEqual(created.wide.wafRuleId);
          expect(updated.wide.action).toEqual("bypass");

          const changed = yield* shield.getCustomWAFRule({ id: created.admin.wafRuleId });
          expect(changed.ruleDescription ?? "").toEqual("");
          expect(changed.ruleConfiguration?.actionType).toEqual(2);
          expect(changed.ruleConfiguration?.severityType).toEqual(2);
          expect(changed.ruleConfiguration?.transformationTypes).toEqual([8, 10]);
          expect(
            changed.ruleConfiguration?.chainedRuleConditions?.map((condition) => [
              condition.variableTypes,
              condition.operatorType,
              condition.value,
              condition.isNegated,
            ]),
          ).toEqual([[{ REMOTE_ADDR: "" }, 13, "203.0.113.0/24", true]]);
          expect(
            (yield* shield.getCustomWAFRule({ id: created.wide.wafRuleId })).ruleConfiguration
              ?.actionType,
          ).toEqual(5);

          const plan = yield* stack.plan(program("second"));
          expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
            "noop",
            "noop",
            "noop",
            "noop",
          ]);

          // An eleventh condition is over the plan's limit.
          const tooMany = yield* shield
            .createCustomWAFRule({
              shieldZoneId,
              ruleName: "probe",
              ruleConfiguration: {
                actionType: 2,
                variableTypes: { REQUEST_URI: "" },
                operatorType: 0,
                value: "/0",
                chainedRuleConditions: Array.from({ length: 10 }, (_, index) => ({
                  variableTypes: { REQUEST_URI: "" },
                  operatorType: 0,
                  value: `/${index + 1}`,
                })),
              },
            })
            .pipe(Effect.flip);
          expect(tooMany._tag).toEqual("CustomWafRuleLimitReached");

          // Without the rules in the stack they are deleted; the zone stays.
          yield* stack.deploy(advancedZone());
          expect(yield* ruleStatus(created.admin.wafRuleId)).toEqual("gone");
          expect(yield* ruleStatus(created.wide.wafRuleId)).toEqual("gone");
          const rules = yield* shield.getCustomWAFRules({ shieldZoneId, page: 1, perPage: 50 });
          expect(rules.data ?? []).toEqual([]);

          yield* stack.destroy();
          expect(yield* waitUntilGone(created.zone.pullZoneId)).toEqual("gone");
        }),
      options,
    );

    test.provider(
      "rate limits past the Basic plan: a third one, long windows, counted per country",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (step: "first" | "second") =>
            Effect.gen(function* () {
              const zone = yield* advancedZone();
              const login = yield* Bunny.Shield.RateLimit("Login", {
                shieldZoneId: zone.shieldZoneId,
                conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/login" }],
                requestCount: 30,
                timeframe: step === "first" ? 60 : 3600,
                blockTime: step === "first" ? 300 : 3600,
                counterKey: step === "first" ? "country" : "ipJa4",
                action: step === "first" ? "rateLimit" : "challenge",
              });
              const api = yield* Bunny.Shield.RateLimit("Api", {
                shieldZoneId: zone.shieldZoneId,
                conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/api" }],
                requestCount: 1000,
                timeframe: 300,
                blockTime: 900,
                counterKey: "asn",
              });
              const search = yield* Bunny.Shield.RateLimit("Search", {
                shieldZoneId: zone.shieldZoneId,
                conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/search" }],
                requestCount: 100,
                timeframe: 900,
                blockTime: 1800,
                counterKey: "ja4",
              });
              return { zone, login, api, search };
            });

          const created = yield* stack.deploy(program("first"));
          const login = yield* shield.getRateLimit({ id: created.login.rateLimitId });
          expect(login.shieldZoneId).toEqual(created.zone.shieldZoneId);
          expect(login.ruleConfiguration?.timeframe).toEqual(60);
          expect(login.ruleConfiguration?.blockTime).toEqual(300);
          expect(login.ruleConfiguration?.counterKeyType).toEqual(2);
          expect(login.ruleConfiguration?.actionType).toEqual(1);
          const api = yield* shield.getRateLimit({ id: created.api.rateLimitId });
          expect(api.ruleConfiguration?.timeframe).toEqual(300);
          expect(api.ruleConfiguration?.blockTime).toEqual(900);
          expect(api.ruleConfiguration?.counterKeyType).toEqual(4);
          const search = yield* shield.getRateLimit({ id: created.search.rateLimitId });
          expect(search.ruleConfiguration?.timeframe).toEqual(900);
          expect(search.ruleConfiguration?.blockTime).toEqual(1800);
          expect(search.ruleConfiguration?.counterKeyType).toEqual(6);

          const updated = yield* stack.deploy(program("second"));
          expect(updated.login.rateLimitId).toEqual(created.login.rateLimitId);
          expect(updated.login.action).toEqual("challenge");
          const changed = yield* shield.getRateLimit({ id: created.login.rateLimitId });
          expect(changed.ruleConfiguration?.timeframe).toEqual(3600);
          expect(changed.ruleConfiguration?.blockTime).toEqual(3600);
          expect(changed.ruleConfiguration?.counterKeyType).toEqual(7);
          expect(changed.ruleConfiguration?.actionType).toEqual(3);

          const plan = yield* stack.plan(program("second"));
          expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
            "noop",
            "noop",
            "noop",
            "noop",
            "noop",
          ]);

          // Without the limits in the stack they are deleted; the zone stays.
          yield* stack.deploy(advancedZone());
          expect(yield* rateLimitStatus(created.login.rateLimitId)).toEqual("gone");
          expect(yield* rateLimitStatus(created.api.rateLimitId)).toEqual("gone");
          expect(yield* rateLimitStatus(created.search.rateLimitId)).toEqual("gone");

          yield* stack.destroy();
          expect(yield* waitUntilGone(created.zone.pullZoneId)).toEqual("gone");
        }),
      options,
    );

    test.provider(
      "access lists past the Basic plan: several custom lists beside a curated one",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (step: "first" | "second") =>
            Effect.gen(function* () {
              const zone = yield* advancedZone({
                accessLists: { "VPN Providers": { action: "log", enabled: step === "first" } },
              });
              const office = yield* Bunny.Shield.AccessList("Office", {
                shieldZoneId: zone.shieldZoneId,
                type: "cidr",
                entries: ["203.0.113.0/24"],
                action: "bypass",
              });
              const countries = yield* Bunny.Shield.AccessList("Countries", {
                shieldZoneId: zone.shieldZoneId,
                type: "country",
                entries: step === "first" ? ["KP"] : ["KP", "IR"],
                action: step === "first" ? "challenge" : "block",
              });
              const networks = yield* Bunny.Shield.AccessList("Networks", {
                shieldZoneId: zone.shieldZoneId,
                type: "asn",
                entries: ["64496"],
                action: "log",
                enabled: step === "first",
              });
              return { zone, office, countries, networks };
            });

          const created = yield* stack.deploy(program("first"));
          const shieldZoneId = created.zone.shieldZoneId;
          const lists = yield* shield.getAccessLists({ shieldZoneId });
          // Advanced: 5 lists and 5000 entries (Basic: 1 and 1000).
          expect(lists.customListLimit).toEqual(5);
          expect(lists.customEntryLimit).toEqual(5000);
          expect(
            (lists.customLists ?? [])
              .map((list) => [list.listId, list.type, list.isEnabled, list.action])
              .sort(),
          ).toEqual(
            [
              [created.office.accessListId, 1, true, 5],
              [created.countries.accessListId, 3, true, 3],
              [created.networks.accessListId, 2, true, 4],
            ].sort(),
          );
          expect((yield* curatedOf(shieldZoneId))("VPN Providers")).toEqual([true, 4]);

          const updated = yield* stack.deploy(program("second"));
          expect(updated.countries.accessListId).toEqual(created.countries.accessListId);
          expect(updated.countries.entryCount).toEqual(2);
          expect(updated.countries.action).toEqual("block");
          expect(updated.networks.enabled).toEqual(false);
          const content = yield* shield.getCustomAccessList({
            shieldZoneId,
            id: created.countries.accessListId,
          });
          expect(content.data?.content).toEqual("KP\nIR");
          expect((yield* curatedOf(shieldZoneId))("VPN Providers")[0]).toEqual(false);

          const plan = yield* stack.plan(program("second"));
          expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
            "noop",
            "noop",
            "noop",
            "noop",
            "noop",
          ]);

          // Without the lists in the stack they are deleted; the zone stays.
          yield* stack.deploy(advancedZone());
          expect(yield* listStatus(shieldZoneId, created.office.accessListId)).toEqual("gone");
          expect(yield* listStatus(shieldZoneId, created.countries.accessListId)).toEqual("gone");
          expect(yield* listStatus(shieldZoneId, created.networks.accessListId)).toEqual("gone");

          yield* stack.destroy();
          expect(yield* waitUntilGone(created.zone.pullZoneId)).toEqual("gone");
        }),
      options,
    );

    test.provider(
      "bindings on a zone no request reached: endpoint metrics, a typed refusal, empty logs",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const deployed = yield* stack.deploy(bindingsProgram);
          const url = deployed.url;
          const shieldZoneId = deployed.zone.shieldZoneId;
          expect(deployed.zone.plan).toEqual("advanced");

          // API Guardian metrics of a real endpoint, which nothing called.
          const guardian = yield* shield.getAPIGuardian({ shieldZoneId });
          const orders = guardian.data?.endpoints?.find(
            (endpoint) => endpoint.requestPath === "/orders",
          );
          expect(orders?.requestMethod).toEqual("POST");
          const endpoint = yield* call(url, "/metrics/api-guardian-endpoint", {
            endpoint: orders?.apiGuardianEndpointId ?? 0,
          });
          expectOk(endpoint);
          expect(endpoint.result.data.totalRequestsInspected).toEqual(0);
          expect(
            Object.keys(endpoint.result.data.overviewPastTwentyEightDays).length,
          ).toBeGreaterThanOrEqual(28);

          // A rule that never triggered has no recommendation; on Advanced
          // that is the rule's refusal, no longer the plan's.
          const none = yield* call(url, "/rule-recommendation", { rule: "000000" });
          expect({ ok: none.ok, tag: none.tag }).toEqual({
            ok: false,
            tag: "TriggeredRuleNotFound",
          });

          // The zone is minutes old and its hostname was never requested:
          // every log read answers, empty.
          const to = yield* Effect.sync(() => Date.now());
          const window = { from: to - 24 * 60 * 60 * 1000, to };
          const found = yield* call(url, "/events/search", window);
          expectOk(found);
          expect({ total: found.result.total, rows: found.result.rows }).toEqual({
            total: 0,
            rows: [],
          });
          const [year = "", month = "", day = ""] = new Date(to)
            .toISOString()
            .slice(0, 10)
            .split("-");
          const dayLog = yield* call(url, "/events/day", { date: `${month}-${day}-${year}` });
          expectOk(dayLog);
          expect(dayLog.result.logs).toEqual([]);
          const grouped = yield* call(url, "/events/group", window);
          expectOk(grouped);
          expect(grouped.result.groups).toEqual([]);
          const csv = yield* call(url, "/events/export", window);
          expectOk(csv);
          expect(String(csv.result).trim().split(/\r?\n/)).toEqual([EXPORT_HEADER]);
          const review = yield* call(url, "/triggered-rules");
          expectOk(review);
          expect(review.result).toMatchObject({ triggeredRules: [], totalTriggeredRules: 0 });

          // The Worker, its scoped key and the zone go.
          yield* stack.destroy();
          expect(yield* waitUntilGone(deployed.zone.pullZoneId)).toEqual("gone");
        }),
      { ...options, timeout: 180_000 },
    );

    // Shield records a request two to three minutes after it was made
    // (144 s and 150 s measured, 2026-12-19): too slow for the default run.
    test.provider.skipIf(!process.env.BUNNY_TEST_SLOW)(
      "bindings on a zone with traffic: the event, its day, group and export, the triggered rule, its recommendation and metrics",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const deployed = yield* stack.deploy(bindingsProgram);
          const url = deployed.url;
          const site = deployed.site;

          // A request the WAF flags: `/.env` trips rule 930130, restricted
          // file access. A new pull zone's hostname takes a few seconds to
          // answer; any answer means the edge saw the request.
          const flagged = `${site}/.env`;
          yield* HttpClient.get(flagged).pipe(
            Effect.timeout("10 seconds"),
            Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
          );

          // The event log: searched until the request is in it, then the
          // day, the groups and the export around it.
          const started = yield* Effect.sync(() => Date.now());
          const found = yield* Effect.suspend(() =>
            call(url, "/events/search", {
              from: started - 60 * 60 * 1000,
              to: Date.now() + 60_000,
            }),
          ).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("10 seconds"),
              until: (body) => !body.ok || body.result.total >= 1,
              times: 30,
            }),
          );
          expectOk(found);
          expect(found.result.total).toBeGreaterThanOrEqual(1);
          const event = found.result.rows[0];
          expect(event.fields.url).toEqual(flagged);
          expect(event.fields.ruleId).toEqual("930130");

          const at = new Date(event.timestamp);
          const [year = "", month = "", day = ""] = at.toISOString().slice(0, 10).split("-");
          const dayLog = yield* call(url, "/events/day", { date: `${month}-${day}-${year}` });
          expectOk(dayLog);
          expect(dayLog.result.logs.length).toBeGreaterThanOrEqual(1);
          expect(dayLog.result.logs[0].labels.ruleId).toEqual("930130");

          const window = { from: at.getTime() - 60_000, to: at.getTime() + 60_000 };
          const grouped = yield* call(url, "/events/group", window);
          expectOk(grouped);
          const group = grouped.result.groups.find(
            (candidate: { key: { ruleId: string } }) => candidate.key.ruleId === "930130",
          );
          expect(group?.count).toBeGreaterThanOrEqual(1);
          const csv = yield* call(url, "/events/export", window);
          expectOk(csv);
          const lines = String(csv.result).trim().split(/\r?\n/);
          expect(lines[0]).toEqual(EXPORT_HEADER);
          expect(lines.slice(1).some((line) => line.includes(flagged))).toEqual(true);

          // The rule the request triggered, and bunny.net's advice on it.
          const review = yield* call(url, "/triggered-rules");
          expectOk(review);
          const triggered = review.result.triggeredRules.find(
            (rule: { ruleId: string }) => rule.ruleId === "930130",
          );
          expect(triggered?.totalTriggeredRequests).toBeGreaterThanOrEqual(1);
          expect(triggered?.ruleLogs[0].labels.ruleId).toEqual("930130");
          expect(Object.keys(triggered?.topTargetedUrls ?? {})).toContain(flagged);

          const recommendation = yield* call(url, "/rule-recommendation", { rule: "930130" });
          expectOk(recommendation);
          expect(recommendation.result.success).toEqual(true);
          expect(recommendation.result.ruleId).toEqual("930130");
          expect(recommendation.result.recommendation.length).toBeGreaterThan(10);

          const ruleMetrics = yield* call(url, "/metrics/waf-rule", { rule: "930130" });
          expectOk(ruleMetrics);
          expect(
            Object.keys(ruleMetrics.result.data.overviewPastTwentyEightDays).length,
          ).toBeGreaterThanOrEqual(28);

          yield* stack.destroy();
          expect(yield* waitUntilGone(deployed.zone.pullZoneId)).toEqual("gone");
        }),
      { ...options, timeout: 540_000 },
    );

    test.provider(
      "removing the zone's resource deletes its pages, switches it off and ends the paid plan",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const deployed = yield* stack.deploy(
            advancedZone({
              uploadScanning: { enabled: true },
              accessLists: { "TOR Exit Nodes": { action: "log" } },
              responsePages: { block: "<h1>Blocked</h1>" },
            }),
          );
          const shieldZoneId = deployed.shieldZoneId;
          expect(deployed.plan).toEqual("advanced");
          expect(deployed.responsePages).toEqual(["block"]);
          expect(yield* pageOf(shieldZoneId, "block")).toEqual("<h1>Blocked</h1>");
          expect((yield* curatedOf(shieldZoneId))("TOR Exit Nodes")).toEqual([true, 4]);

          // The pull zone stays in the stack and the Shield zone's resource
          // leaves it, so its delete runs (bunny.net can't delete the zone
          // itself while its pull zone exists).
          yield* stack.deploy(AdvancedSite);
          const zone = yield* zoneOf(shieldZoneId);
          expect(zone?.pullZoneId).toEqual(deployed.pullZoneId);
          expect(zone?.wafEnabled).toEqual(false);
          // Back on the free plan, with its limits.
          expect(zone?.planType).toEqual(0);
          expect(zone?.customWafRulesLimit).toEqual(0);
          expect(zone?.rateLimitRulesLimit).toEqual(2);
          expect((yield* curatedOf(shieldZoneId))("TOR Exit Nodes")[0]).toEqual(false);
          expect((yield* shield.getUploadScanning({ shieldZoneId })).data?.isEnabled).toEqual(
            false,
          );
          // The paid features refuse again.
          const page = yield* shield
            .getCustomResponsePage({ shieldZoneId, pageType: "block" })
            .pipe(Effect.flip);
          expect(page._tag).toEqual("CustomResponsePagePlanRequired");
          const bots = yield* shield.getCurrentBotDetection({ shieldZoneId }).pipe(Effect.flip);
          expect(bots._tag).toEqual("BotDetectionPlanRequired");

          yield* stack.destroy();
          expect(yield* waitUntilGone(deployed.pullZoneId)).toEqual("gone");
        }),
      options,
    );
  },
);
