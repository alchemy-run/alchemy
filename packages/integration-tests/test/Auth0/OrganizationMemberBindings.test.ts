import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import OrgMembersAction, {
  OrgMembersOrganization,
  OrgMembersRole,
} from "./fixtures/org-members-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";
import {
  connectionGone,
  createScenarioUser,
  deleteScenarioUser,
  organizationGone,
  scenarioUsersConnection,
  userGone,
} from "./orgBindingBatch.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

/**
 * Four applications: the two scenarios', the Action's identity and the
 * users connection's setup application.
 */
const Stack = Alchemy.Stack(
  "Auth0OrgMemberBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("OrgMembers", [
      "org-members",
      "org-member-removal",
    ]);
    const { connection, setup } = yield* scenarioUsersConnection("OrgMembers");
    const organization = yield* OrgMembersOrganization;
    yield* OrgMembersRole;
    yield* OrgMembersAction;
    return {
      domain: apps["org-members"].domain,
      audience: api.identifier,
      connectionId: connection.connectionId,
      connectionName: connection.name,
      organizationId: organization.organizationId,
      setup: { clientId: setup.clientId, clientSecret: setup.clientSecret },
      members: {
        clientId: apps["org-members"].clientId,
        clientSecret: apps["org-members"].clientSecret,
      },
      removal: {
        clientId: apps["org-member-removal"].clientId,
        clientSecret: apps["org-member-removal"].clientSecret,
      },
    };
  }),
);

/** The batch's whole life (see `runBatch`). */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const user = (label: string, clientId: string) =>
          createScenarioUser({
            domain: out.domain,
            setup: out.setup,
            connection: out.connectionName,
            label,
            clientId,
          });
        const run = (app: typeof out.members) =>
          runScenario({
            domain: out.domain,
            audience: out.audience,
            clientId: app.clientId,
            clientSecret: app.clientSecret,
          });
        const memberId = yield* user("orgmembers", out.members.clientId);
        const removalId = yield* user("orgremoval", out.removal.clientId);
        const members = yield* run(out.members);
        const removal = yield* run(out.removal);
        yield* deleteScenarioUser("orgmembers", out.members.clientId);
        yield* deleteScenarioUser("orgremoval", out.removal.clientId);
        return { memberId, removalId, members, removal };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

describe("Auth0 organization member bindings", { tags }, () => {
  test(
    "the scenarios ran and left nothing behind",
    Effect.gen(function* () {
      const { members, removal, out, memberId, removalId } = yield* fixture;
      expect(members.error).toBeUndefined();
      expect(removal.error).toBeUndefined();
      expect(yield* userGone(memberId)).toEqual("gone");
      expect(yield* userGone(removalId)).toEqual("gone");
      expect(yield* connectionGone(out.connectionId)).toEqual("gone");
      expect(yield* organizationGone(out.organizationId)).toEqual("gone");
    }),
  );

  describe("AddOrganizationMembers", () => {
    test(
      "adds a user to the bound organization",
      Effect.gen(function* () {
        const { members } = yield* fixture;
        expect(members.error).toBeUndefined();
        expect(members.result?.member).toEqual(true);
      }),
    );
  });

  describe("ListOrganizationMembers", () => {
    test(
      "lists the organization's members",
      Effect.gen(function* () {
        const { members, removal } = yield* fixture;
        expect(members.error).toBeUndefined();
        expect(members.result?.member).toEqual(true);
        expect(removal.result?.memberRemoved).toEqual(true);
      }),
    );
  });

  describe("RemoveOrganizationMembers", () => {
    test(
      "removes a member from the organization",
      Effect.gen(function* () {
        const { removal } = yield* fixture;
        expect(removal.error).toBeUndefined();
        expect(removal.result?.memberRemoved).toEqual(true);
      }),
    );
  });

  describe("AssignOrganizationMemberRoles", () => {
    test(
      "gives a member a role in the organization",
      Effect.gen(function* () {
        const { members } = yield* fixture;
        expect(members.error).toBeUndefined();
        expect(members.result?.roles).toEqual(true);
      }),
    );
  });

  describe("ListOrganizationMemberRoles", () => {
    test(
      "lists a member's roles in the organization",
      Effect.gen(function* () {
        const { members, removal } = yield* fixture;
        expect(members.error).toBeUndefined();
        expect(members.result?.roles).toEqual(true);
        expect(removal.result?.roleRemoved).toEqual(true);
      }),
    );
  });

  describe("RemoveOrganizationMemberRoles", () => {
    test(
      "takes a role away from a member",
      Effect.gen(function* () {
        const { removal } = yield* fixture;
        expect(removal.error).toBeUndefined();
        expect(removal.result?.roleRemoved).toEqual(true);
      }),
    );
  });

  describe("ListOrganizationMemberEffectiveRoles", () => {
    test(
      "lists a member's effective roles, the directly assigned one included",
      Effect.gen(function* () {
        const { members } = yield* fixture;
        expect(members.error).toBeUndefined();
        expect(members.result?.effective).toEqual(true);
      }),
    );
  });

  describe("GetBlockedIp", () => {
    test(
      "an IP that was never blocked answers NotFound",
      Effect.gen(function* () {
        const { removal } = yield* fixture;
        expect(removal.error).toBeUndefined();
        expect(removal.result?.blockedIp).toEqual("NotFound");
      }),
    );
  });

  describe("UnblockIp", () => {
    test(
      "unblocking an IP that was never blocked succeeds",
      Effect.gen(function* () {
        const { removal } = yield* fixture;
        expect(removal.error).toBeUndefined();
        expect(removal.result?.unblockIp).toEqual("ok");
      }),
    );
  });
});
