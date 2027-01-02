import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { distilled, runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import OrgRolesAction, { OrgRolesOrganization, OrgRolesRole } from "./fixtures/org-roles-action.ts";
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

/** Three applications: the scenario's, the Action's identity and the users setup application. */
const Stack = Alchemy.Stack(
  "Auth0OrgRoleBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("OrgRoles", ["org-role-reads"]);
    const { connection, setup } = yield* scenarioUsersConnection("OrgRoles");
    const organization = yield* OrgRolesOrganization;
    const role = yield* OrgRolesRole;
    yield* OrgRolesAction;
    const app = apps["org-role-reads"];
    return {
      domain: app.domain,
      audience: api.identifier,
      connectionId: connection.connectionId,
      connectionName: connection.name,
      organizationId: organization.organizationId,
      roleId: role.roleId,
      setup: { clientId: setup.clientId, clientSecret: setup.clientSecret },
      reads: { clientId: app.clientId, clientSecret: app.clientSecret },
    };
  }),
);

/** The batch's whole life (see `runBatch`). */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        // The member the scenario reads: created, added and given the role out of band.
        const userId = yield* createScenarioUser({
          domain: out.domain,
          setup: out.setup,
          connection: out.connectionName,
          label: "orgroles",
          clientId: out.reads.clientId,
        });
        yield* distilled(auth0.postMembers({ id: out.organizationId, members: [userId] }));
        yield* distilled(
          auth0.createOrganizationMemberRole({
            id: out.organizationId,
            user_id: userId,
            roles: [out.roleId],
          }),
        );
        const reads = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.reads.clientId,
          clientSecret: out.reads.clientSecret,
        });
        yield* deleteScenarioUser("orgroles", out.reads.clientId);
        return { userId, reads };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

describe("Auth0 organization role bindings", { tags }, () => {
  test(
    "the scenario ran and left nothing behind",
    Effect.gen(function* () {
      const { reads, out, userId } = yield* fixture;
      expect(reads.error).toBeUndefined();
      expect(yield* userGone(userId)).toEqual("gone");
      expect(yield* connectionGone(out.connectionId)).toEqual("gone");
      expect(yield* organizationGone(out.organizationId)).toEqual("gone");
    }),
  );

  describe("ListOrganizationMemberRoleSourceGroups", () => {
    test(
      "lists the groups a member's role comes from (none: it was assigned directly)",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.sourceGroups).toEqual(0);
      }),
    );
  });

  describe("ListOrganizationRoleMembers", () => {
    test(
      "lists the members holding a role in the organization",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.roleMember).toEqual(true);
      }),
    );
  });

  describe("ListOrganizationRoleGroups", () => {
    test(
      "lists the groups holding a role in the organization (none)",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.roleGroups).toEqual(0);
      }),
    );
  });

  describe("ListOrganizationGroups", () => {
    test(
      "lists the organization's groups (none: groups come from directory sync)",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.groups).toEqual(0);
      }),
    );
  });

  describe("ListOrganizationGroupRoles", () => {
    test(
      "a group that does not exist answers NotFound",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.groupRoles).toEqual("NotFound");
      }),
    );
  });
});
