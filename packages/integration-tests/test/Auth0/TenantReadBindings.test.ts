import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import TenantReadsAction, {
  TenantReadsProfile,
  TenantReadsRole,
} from "./fixtures/tenant-reads-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";
import {
  connectionGone,
  createScenarioUser,
  deleteScenarioUser,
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
  "Auth0TenantReadBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("TenantReads", ["tenant-reads"]);
    const { connection, setup } = yield* scenarioUsersConnection("TenantReads");
    yield* TenantReadsProfile;
    yield* TenantReadsRole;
    yield* TenantReadsAction;
    const app = apps["tenant-reads"];
    return {
      domain: app.domain,
      audience: api.identifier,
      connectionId: connection.connectionId,
      connectionName: connection.name,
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
        // The user the scenario gives the role: created out of band.
        const userId = yield* createScenarioUser({
          domain: out.domain,
          setup: out.setup,
          connection: out.connectionName,
          label: "rolereads",
          clientId: out.reads.clientId,
        });
        const reads = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.reads.clientId,
          clientSecret: out.reads.clientSecret,
        });
        yield* deleteScenarioUser("rolereads", out.reads.clientId);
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

describe("Auth0 SSO ticket, role user and log bindings", { tags }, () => {
  test(
    "the scenario ran and left nothing behind",
    Effect.gen(function* () {
      const { reads, out, userId } = yield* fixture;
      expect(reads.error).toBeUndefined();
      expect(yield* userGone(userId)).toEqual("gone");
      expect(yield* connectionGone(out.connectionId)).toEqual("gone");
    }),
  );

  describe("CreateSsoTicket", () => {
    test(
      "creates a self-service SSO ticket on the bound profile",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.ticket).toEqual(true);
      }),
    );
  });

  describe("RevokeSsoTicket", () => {
    test(
      "revokes the ticket",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.revoked).toEqual("ok");
      }),
    );
  });

  describe("AssignRoleUsers", () => {
    test(
      "assigns the bound role to a user",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.roleUser).toEqual(true);
      }),
    );
  });

  describe("ListRoleUsers", () => {
    test(
      "lists the role's users",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.roleUser).toEqual(true);
      }),
    );
  });

  describe("ListLogs", () => {
    test(
      "lists the tenant's log entries",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.logs).toEqual(1);
      }),
    );
  });

  describe("GetLog", () => {
    test(
      "reads a log entry by ID",
      Effect.gen(function* () {
        const { reads } = yield* fixture;
        expect(reads.error).toBeUndefined();
        expect(reads.result?.logRead).toEqual(true);
      }),
    );
  });
});
