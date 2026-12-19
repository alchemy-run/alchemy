import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { distilled, runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import UsersAction, { UsersConnection } from "./fixtures/users-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

const Stack = Alchemy.Stack(
  "Auth0UserBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("Users", ["users"]);
    const connection = yield* UsersConnection;
    yield* UsersAction;
    return {
      domain: apps.users.domain,
      audience: api.identifier,
      connectionId: connection.connectionId,
      users: { clientId: apps.users.clientId, clientSecret: apps.users.clientSecret },
    };
  }),
);

/**
 * The batch's whole life: deploy the Action and its applications, run the
 * scenario, destroy them (see `runBatch`). Three applications: the
 * scenario's, the connection's and the Action's own.
 */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const users = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.users.clientId,
          clientSecret: out.users.clientSecret,
        });
        return { users };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 180_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const deployed = yield* fixture;
    yield* destroy(Stack);
    // The scenario deletes its user; the connection, and any user a failed
    // run left in it, go with the stack.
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

describe("Auth0 user bindings", { tags }, () => {
  test(
    "the users scenario ran",
    Effect.gen(function* () {
      const { users } = yield* fixture;
      expect(users.error).toBeUndefined();
    }),
  );

  describe("CreateUser", () => {
    test(
      "creates a user in the bound connection",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.created).toEqual(true);
      }),
    );
  });

  describe("GetUser", () => {
    test(
      "reads a user by id",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.readEmail).toEqual(true);
      }),
    );
  });

  describe("UpdateUser", () => {
    test(
      "updates a user's app_metadata",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.updated).toEqual("updated");
      }),
    );
  });

  describe("GetUsersByEmail", () => {
    test(
      "finds a user by email",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.byEmail).toEqual(true);
      }),
    );
  });

  describe("ListUsers", () => {
    test(
      "lists the tenant's users",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.listed).toEqual(true);
      }),
    );
  });

  describe("ListUserLogs", () => {
    test(
      "lists the user's log events",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.logs).toEqual(true);
      }),
    );
  });

  describe("DeleteUser", () => {
    test(
      "deletes a user",
      Effect.gen(function* () {
        const { users } = yield* fixture;
        expect(users.result?.gone).toEqual(true);
      }),
    );
  });
});
