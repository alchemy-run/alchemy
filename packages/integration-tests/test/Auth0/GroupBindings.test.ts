import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import GroupsAction, { GroupsRole } from "./fixtures/groups-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

/** Two applications: the scenario's and the Action's identity. */
const Stack = Alchemy.Stack(
  "Auth0GroupBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("Groups", ["group-probes"]);
    yield* GroupsRole;
    yield* GroupsAction;
    const app = apps["group-probes"];
    return {
      domain: app.domain,
      audience: api.identifier,
      probes: { clientId: app.clientId, clientSecret: app.clientSecret },
    };
  }),
);

/** The batch's whole life (see `runBatch`). */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const probes = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.probes.clientId,
          clientSecret: out.probes.clientSecret,
        });
        return { probes };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

/**
 * Groups come only from a connection's directory sync, so the operations on
 * one group are called with an ID that no group has: 404 `NotFound` proves
 * the binding's wiring and scope (a missing scope answers 403 first).
 */
const probe = (key: string) => () =>
  test(
    "a group that does not exist answers NotFound",
    Effect.gen(function* () {
      const { probes } = yield* fixture;
      expect(probes.error).toBeUndefined();
      expect(probes.result?.[key]).toEqual("NotFound");
    }),
    { tags },
  );

/** Removing groups from a role is idempotent: a group that doesn't hold it is skipped. */
const removeRoleGroups = () =>
  describe("RemoveRoleGroups", () => {
    test(
      "removing a group that does not exist from the role succeeds",
      Effect.gen(function* () {
        const { probes } = yield* fixture;
        expect(probes.error).toBeUndefined();
        expect(probes.result?.removeRoleGroups).toEqual("ok");
      }),
      { tags },
    );
  });

describe("Auth0 group bindings", { tags }, () => {
  test(
    "the scenario ran",
    Effect.gen(function* () {
      const { probes } = yield* fixture;
      expect(probes.error).toBeUndefined();
    }),
  );

  describe("ListGroups", () => {
    test(
      "lists the tenant's groups",
      Effect.gen(function* () {
        const { probes } = yield* fixture;
        expect(probes.error).toBeUndefined();
        expect(probes.result?.groups).toEqual(true);
      }),
    );
  });

  describe("ListRoleGroups", () => {
    test(
      "lists the groups holding the bound role (none)",
      Effect.gen(function* () {
        const { probes } = yield* fixture;
        expect(probes.error).toBeUndefined();
        expect(probes.result?.roleGroups).toEqual(0);
      }),
    );
  });

  describe("GetGroup", probe("getGroup"));
  describe("DeleteGroup", probe("deleteGroup"));
  describe("ListGroupRoles", probe("listGroupRoles"));
  describe("ListGroupMembers", probe("listGroupMembers"));
  describe("AssignGroupRoles", probe("assignGroupRoles"));
  describe("RemoveGroupRoles", probe("removeGroupRoles"));
  describe("AssignRoleGroups", probe("assignRoleGroups"));
  removeRoleGroups();
});
