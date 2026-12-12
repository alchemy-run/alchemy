import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { distilled, runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import UserSecurityAction, { SecurityConnection } from "./fixtures/user-security-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];
const scenario = "user-security";

const Stack = Alchemy.Stack(
  "Auth0UserSecurityBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("UserSecurity", [scenario]);
    const connection = yield* SecurityConnection;
    yield* UserSecurityAction;
    return {
      domain: apps[scenario].domain,
      audience: api.identifier,
      clientId: apps[scenario].clientId,
      clientSecret: apps[scenario].clientSecret,
      connectionId: connection.connectionId,
    };
  }),
);

// The batch's whole life (deploy, run the scenario, destroy) in one hook
// that holds the credentials-exchange trigger and an applications permit.
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const run = yield* runScenario(out);
        return { run };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

// Cleanup after a failed hook, then: the scenario deletes its users; the
// connection, and any user a failed run left in it, go with the stack.
afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    yield* destroy(Stack);
    const deployed = yield* fixture;
    const connectionId = deployed?.out.connectionId;
    if (connectionId !== undefined) {
      const status = yield* distilled(
        auth0.getConnection({ id: connectionId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("ConnectionNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(status).toEqual("gone");
    }
  }),
  { exclusive: batchExclusive, timeout: 120_000 },
);

describe("Auth0 user security bindings", { tags }, () => {
  test(
    "the scenario ran",
    Effect.gen(function* () {
      const { run } = yield* fixture;
      expect(run.error).toBeUndefined();
    }),
  );

  describe("DeleteUserMultifactorProvider", () => {
    test(
      "removes the user's Google Authenticator configuration",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["DeleteUserMultifactorProvider"]).toEqual("ok");
      }),
    );
  });

  describe("RegenerateUserRecoveryCode", () => {
    test(
      "regenerates the user's recovery code",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["RegenerateUserRecoveryCode"]).toEqual("ok");
      }),
    );
  });

  describe("ClearUserRiskAssessors", () => {
    test(
      "clears the user's new-device assessor",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ClearUserRiskAssessors"]).toEqual("ok");
      }),
    );
  });

  describe("RevokeUserAccess", () => {
    test(
      "revokes the user's sessions and refresh tokens",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["RevokeUserAccess"]).toEqual("ok");
      }),
    );
  });

  describe("ListUserConnectedAccounts", () => {
    test(
      "lists the user's connected accounts",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ListUserConnectedAccounts"]).toEqual("ok");
      }),
    );
  });
});
