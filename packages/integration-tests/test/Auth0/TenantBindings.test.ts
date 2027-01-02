import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import DestructiveAction, { RotatedClient } from "./fixtures/destructive-action.ts";
import TenantAction, {
  TenantDirectory,
  TenantDirectoryAgent,
  TenantUsersConnection,
  TenantWorkspace,
} from "./fixtures/tenant-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";
import {
  connectionGone,
  createScenarioUser,
  deleteScenarioUser,
  enableSetupOn,
  scenarioUsersSetup,
  userGone,
} from "./orgBindingBatch.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

/** The logical id `Auth0Bindings` gives the destructive Action's grant. */
const DESTRUCTIVE_GRANT_ID = "DestructiveBindingsActionAuth0IdentityGrant";

test.provider(
  "the destructive bindings plan their scopes on the host's grant (never called)",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          yield* RotatedClient;
          yield* DestructiveAction;
        }),
      );
      const resources = plan.resources as Record<
        string,
        { bindings: ReadonlyArray<{ sid: string; data?: { scope?: string[] } }> }
      >;
      const grant = resources[DESTRUCTIVE_GRANT_ID]!;
      const scopes = Object.fromEntries(
        grant.bindings.map((binding) => [binding.sid, binding.data?.scope ?? []]),
      );
      expect(scopes).toEqual({
        "Allow(DestructiveBindingsAction, Auth0.RotateSigningKey)": ["create:signing_keys"],
        "Allow(DestructiveBindingsAction, Auth0.RevokeSigningKey)": ["update:signing_keys"],
        "Allow(DestructiveBindingsAction, Auth0.RekeyEncryptionKeys)": ["create:encryption_keys"],
        "Allow(DestructiveBindingsAction, Auth0.RotateClientSecret(DestructiveRotatedClient))": [
          "update:client_keys",
        ],
      });
    }),
  { tags },
);

/**
 * Three applications: the scenario's, the Action's identity and the users
 * setup application (the AD and workspace connections enable none).
 */
const Stack = Alchemy.Stack(
  "Auth0TenantBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("Tenant", ["tenant-ops"]);
    const setup = yield* scenarioUsersSetup("Tenant");
    const connection = yield* TenantUsersConnection;
    const agent = yield* TenantDirectoryAgent;
    const workspace = yield* TenantWorkspace;
    yield* TenantDirectory;
    yield* TenantAction;
    const app = apps["tenant-ops"];
    return {
      domain: app.domain,
      audience: api.identifier,
      connectionId: connection.connectionId,
      connectionName: connection.name,
      workspaceId: workspace.connectionId,
      agentId: agent.connectionId,
      setup: { clientId: setup.clientId, clientSecret: setup.clientSecret },
      ops: { clientId: app.clientId, clientSecret: app.clientSecret },
    };
  }),
);

/** The batch's whole life (see `runBatch`). */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        // The user the scenario enrolls and deletes by email: created out of band.
        yield* enableSetupOn(out.connectionId, out.setup.clientId);
        const userId = yield* createScenarioUser({
          domain: out.domain,
          setup: out.setup,
          connection: out.connectionName,
          label: "tenantops",
          clientId: out.ops.clientId,
        });
        const ops = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.ops.clientId,
          clientSecret: out.ops.clientSecret,
        });
        const deletedByEmail = yield* userGone(userId);
        yield* deleteScenarioUser("tenantops", out.ops.clientId);
        return { userId, deletedByEmail, ops };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

describe("Auth0 connection, Guardian, execution, key and stats bindings", { tags }, () => {
  test(
    "the scenario ran and left nothing behind",
    Effect.gen(function* () {
      const { ops, out } = yield* fixture;
      expect(ops.error).toBeUndefined();
      expect(yield* connectionGone(out.connectionId)).toEqual("gone");
      expect(yield* connectionGone(out.workspaceId)).toEqual("gone");
      expect(yield* connectionGone(out.agentId)).toEqual("gone");
    }),
  );

  describe("DeleteConnectionUserByEmail", () => {
    test(
      "deletes the bound connection's user by email",
      Effect.gen(function* () {
        const { ops, deletedByEmail } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.deleteByEmail).toEqual("ok");
        expect(deletedByEmail).toEqual("gone");
      }),
    );
  });

  describe("GetConnectionStatus", () => {
    test(
      "an AD connection no connector serves answers ConnectionConnectorNotConnected",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.status).toMatch(/^ConnectionConnectorNotConnected: not connected/);
      }),
    );
  });

  describe("RotateConnectionKey", () => {
    test(
      "a database connection has no keys to rotate",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.rotate).toMatch(/^BadRequest: /);
      }),
    );
  });

  describe("SyncDirectoryProvisioning", () => {
    test(
      "a workspace whose setup is incomplete refuses to synchronize",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.sync).toMatch(/^DirectorySetupIncomplete: .*setup is incomplete/);
      }),
    );
  });

  describe("CreateGuardianEnrollmentTicket", () => {
    test(
      "creates an enrollment ticket for a user without sending mail",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.ticket).toEqual(true);
      }),
    );
  });

  describe("GetGuardianEnrollment", () => {
    test(
      "an enrollment that does not exist answers GuardianEnrollmentNotFound",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.getEnrollment).toEqual("GuardianEnrollmentNotFound");
      }),
    );
  });

  describe("DeleteGuardianEnrollment", () => {
    test(
      "deleting an enrollment that does not exist answers GuardianEnrollmentNotFound",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.deleteEnrollment).toEqual("GuardianEnrollmentNotFound");
      }),
    );
  });

  describe("ListSigningKeys", () => {
    test(
      "lists the tenant's signing keys",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.keys).toBeGreaterThan(0);
      }),
    );
  });

  describe("GetSigningKey", () => {
    test(
      "reads a signing key by kid",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.keyRead).toEqual(true);
      }),
    );
  });

  describe("GetActionExecution", () => {
    test(
      "an execution that does not exist answers NotFound",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.execution).toEqual("NotFound");
      }),
    );
  });

  describe("GetActiveUserCount", () => {
    test(
      "reads the tenant's active user count",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.activeUsers).toEqual("number");
      }),
    );
  });

  describe("GetDailyStats", () => {
    test(
      "reads the tenant's daily stats",
      Effect.gen(function* () {
        const { ops } = yield* fixture;
        expect(ops.error).toBeUndefined();
        expect(ops.result?.daily).toEqual(true);
      }),
    );
  });
});
