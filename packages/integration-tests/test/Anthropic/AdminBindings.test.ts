import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import AnthropicAdminWorker, { AdminWorkerToken } from "./fixtures/admin-worker.ts";
import { STANDING_WORKSPACE, StandingWorkspace } from "./fixtures/standing.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AnthropicAdminBindingsStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const workspace = yield* StandingWorkspace;
    const token = yield* AdminWorkerToken;
    const worker = yield* AnthropicAdminWorker;
    return {
      url: worker.url.as<string>(),
      token: token.text,
      workspaceId: workspace.workspaceId,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { exclusive: "anthropic:standing-workspace" });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:anthropic", "provider:cloudflare", "provider:cloudflare:worker", "live"];

const get = <A>(path: string) =>
  Effect.gen(function* () {
    const { url, token } = yield* stack;
    // A fresh workers.dev URL answers 404 until it propagates.
    const client = HttpClient.filterStatus(
      yield* HttpClient.HttpClient,
      (status) => status !== 404,
    );
    const res = yield* client
      .get(`${url}${path}`, { headers: { authorization: `Bearer ${Redacted.value(token)}` } })
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    const body = (yield* res.json) as A & { error?: string; detail?: string };
    expect(body.detail).toBeUndefined();
    expect(res.status).toBe(200);
    return body;
  });

test(
  "refuses a caller without the stack's token",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = HttpClient.filterStatus(
      yield* HttpClient.HttpClient,
      (status) => status !== 404,
    );
    const res = yield* client
      .get(`${url}/organization`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    expect(res.status).toBe(401);
  }),
  { tags, timeout: 120_000 },
);

describe("ReadOrganization", () => {
  test(
    "reads the organization, its members, workspaces, keys, invites and rate limits",
    Effect.gen(function* () {
      const body = yield* get<{
        roleCatalogue: string;
        organizationType: string;
        hasName: boolean;
        users: number;
        roles: string[];
        userMatches: boolean;
        missingUser: boolean;
        workspaces: string[];
        activeKeys: number;
        keyStatus: string;
        keyFields: string[];
        missingKey: boolean;
        batchGroups: string[];
        batchLimitTypes: string[];
        workspaceLimits: number;
      }>(`/organization?workspace=${STANDING_WORKSPACE}`);
      expect(body.organizationType).toBe("organization");
      // The suite's key has `api:admin` alone: the role catalogue is refused, typed.
      expect(body.roleCatalogue).toBe("MissingScopes");
      expect(body.hasName).toBe(true);
      expect(body.users).toBeGreaterThan(0);
      expect(body.roles).toContain("admin");
      expect(body.userMatches).toBe(true);
      expect(body.missingUser).toBe(true);
      expect(body.workspaces).toContain(STANDING_WORKSPACE);
      expect(body.activeKeys).toBeGreaterThan(0);
      expect(body.keyStatus).toBe("active");
      // A key's secret is never returned.
      expect(body.keyFields).toContain("partial_key_hint");
      expect(body.keyFields).not.toContain("key");
      expect(body.missingKey).toBe(true);
      expect(body.batchGroups).toEqual(["batch"]);
      expect(body.batchLimitTypes).toContain("requests_per_minute");
      expect(body.workspaceLimits).toBeGreaterThan(0);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadUsage", () => {
  test(
    "reads token usage, cost and Claude Code activity",
    Effect.gen(function* () {
      const body = yield* get<{
        day: string;
        messageBuckets: number;
        firstBucketStart: string;
        costBuckets: number;
        claudeCode: number;
        analyticsUsage: string[];
        analyticsCost: string[];
      }>("/usage");
      // The test workspace is used every day, so yesterday has slices.
      expect(body.analyticsUsage.length).toBeGreaterThan(0);
      expect(body.analyticsUsage[0]).toBe(`${body.day}T00:00:00Z`);
      expect(body.analyticsCost.length).toBeGreaterThan(0);
      expect(body.messageBuckets).toBeGreaterThan(0);
      expect(body.firstBucketStart).toBe(`${body.day}T00:00:00Z`);
      expect(body.costBuckets).toBeGreaterThan(0);
      expect(body.claudeCode).toBeGreaterThanOrEqual(0);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadAnalytics", () => {
  test(
    "asks for every activity report",
    Effect.gen(function* () {
      const body = yield* get<Record<string, string>>("/analytics");
      // The suite's key has `api:admin` alone: every report wants `read:analytics`.
      const reports = [
        "summaries",
        "users",
        "chatProjects",
        "sessionProjects",
        "connectors",
        "plugins",
        "skills",
        "artifacts",
        "usageReport",
        "costReport",
        "userUsageReport",
        "userCostReport",
      ];
      expect(body).toEqual(Object.fromEntries(reports.map((name) => [name, "MissingScopes"])));
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ReadPlugins", () => {
  test(
    "asks for plugins, marketplaces, spend and an external key's state",
    Effect.gen(function* () {
      const body = yield* get<Record<string, string>>("/plugins");
      // The suite's key has no plugin scope, the organization is not one
      // that has spend limits, and the external key does not exist.
      expect(body).toEqual({
        list: "MissingScopes",
        versions: "MissingScopes",
        version: "MissingScopes",
        download: "MissingScopes",
        shares: "MissingScopes",
        marketplaces: "MissingScopes",
        validateRepository: "MissingScopes",
        validateArchive: "MissingScopes",
        effectiveSpendLimits: "OrganizationTypeNotSupported",
        validateExternalKey: "NotFound",
      });
    }),
    { tags, timeout: 120_000 },
  );
});

describe("UpdateApiKey", () => {
  test(
    "updates an API key in place",
    Effect.gen(function* () {
      const body = yield* get<{ updated: boolean; sameName: boolean; sameStatus: boolean }>(
        "/api-key",
      );
      expect(body.updated).toBe(true);
      expect(body.sameName).toBe(true);
      expect(body.sameStatus).toBe(true);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("CreateWorkspace", () => {
  test(
    "reads and tags a workspace, and adds, promotes and removes a member",
    Effect.gen(function* () {
      const body = yield* get<{
        found: boolean;
        name: string;
        missing: boolean;
        tagged: string;
        cleared: string | null;
        mine: number;
        membership: { tested: boolean; added: string; raised: string; stillMember: boolean };
      }>(`/workspace?workspace=${STANDING_WORKSPACE}`);
      expect(body.found).toBe(true);
      expect(body.name).toBe(STANDING_WORKSPACE);
      expect(body.missing).toBe(true);
      expect(body.tagged).toBe("tagged");
      expect(body.cleared).toBeNull();
      // `list()` is only what this host created: not the stack's workspace.
      expect(body.mine).toBe(0);
      expect(body.membership.tested).toBe(true);
      expect(body.membership.added).toBe("workspace_user");
      expect(body.membership.raised).toBe("workspace_developer");
      expect(body.membership.stillMember).toBe(false);
    }),
    { tags, timeout: 120_000, exclusive: "anthropic:standing-workspace" },
  );
});
