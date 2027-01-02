import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import OrgInvitationsAction, {
  OrgInvitationsClient,
  OrgInvitationsOrganization,
  OrgInvitationsRole,
} from "./fixtures/org-invitations-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";
import { organizationGone } from "./orgBindingBatch.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

/** Three applications: the scenario's, the Action's identity and the invitation's client. */
const Stack = Alchemy.Stack(
  "Auth0OrgInvitationBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("OrgInvitations", ["org-invitations"]);
    const organization = yield* OrgInvitationsOrganization;
    yield* OrgInvitationsClient;
    yield* OrgInvitationsRole;
    yield* OrgInvitationsAction;
    const app = apps["org-invitations"];
    return {
      domain: app.domain,
      audience: api.identifier,
      organizationId: organization.organizationId,
      invitations: { clientId: app.clientId, clientSecret: app.clientSecret },
    };
  }),
);

/** The batch's whole life (see `runBatch`). */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const invitations = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.invitations.clientId,
          clientSecret: out.invitations.clientSecret,
        });
        return { invitations };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

describe("Auth0 organization invitation bindings", { tags }, () => {
  test(
    "the scenario ran and left nothing behind",
    Effect.gen(function* () {
      const { invitations, out } = yield* fixture;
      expect(invitations.error).toBeUndefined();
      // The scenario deletes its invitation; the organization (and any
      // invitation a failed run left in it) goes with the stack.
      expect(invitations.result?.gone).toEqual("NotFound");
      expect(yield* organizationGone(out.organizationId)).toEqual("gone");
    }),
  );

  describe("CreateOrganizationInvitation", () => {
    test(
      "invites an address to the bound organization without sending mail",
      Effect.gen(function* () {
        const { invitations } = yield* fixture;
        expect(invitations.error).toBeUndefined();
        expect(invitations.result?.created).toEqual(true);
      }),
    );
  });

  describe("GetOrganizationInvitation", () => {
    test(
      "reads an invitation by ID, and a deleted one answers NotFound",
      Effect.gen(function* () {
        const { invitations } = yield* fixture;
        expect(invitations.error).toBeUndefined();
        expect(invitations.result?.readEmail).toEqual(true);
        expect(invitations.result?.gone).toEqual("NotFound");
      }),
    );
  });

  describe("ListOrganizationInvitations", () => {
    test(
      "lists the organization's invitations",
      Effect.gen(function* () {
        const { invitations } = yield* fixture;
        expect(invitations.error).toBeUndefined();
        expect(invitations.result?.listed).toEqual(true);
      }),
    );
  });

  describe("DeleteOrganizationInvitation", () => {
    test(
      "deletes an invitation",
      Effect.gen(function* () {
        const { invitations } = yield* fixture;
        expect(invitations.error).toBeUndefined();
        expect(invitations.result?.gone).toEqual("NotFound");
      }),
    );
  });

  describe("AssignOrganizationGroupRoles", () => {
    test(
      "a group that does not exist answers NotFound",
      Effect.gen(function* () {
        const { invitations } = yield* fixture;
        expect(invitations.error).toBeUndefined();
        expect(invitations.result?.assignGroupRoles).toEqual("NotFound");
      }),
    );
  });

  describe("RemoveOrganizationGroupRoles", () => {
    test(
      "a group that does not exist answers NotFound",
      Effect.gen(function* () {
        const { invitations } = yield* fixture;
        expect(invitations.error).toBeUndefined();
        expect(invitations.result?.removeGroupRoles).toEqual("NotFound");
      }),
    );
  });
});
