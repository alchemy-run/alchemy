import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { distilled, runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import UserRefreshTokensAction, {
  RefreshTokensConnection,
} from "./fixtures/user-refresh-tokens-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];
const scenario = "user-refresh-tokens";

const Stack = Alchemy.Stack(
  "Auth0UserRefreshTokenBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("UserRefreshTokens", [scenario]);
    const connection = yield* RefreshTokensConnection;
    yield* UserRefreshTokensAction;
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

describe("Auth0 user refresh token bindings", { tags }, () => {
  test(
    "the scenario ran",
    Effect.gen(function* () {
      const { run } = yield* fixture;
      expect(run.error).toBeUndefined();
    }),
  );

  describe("ListUserRefreshTokens", () => {
    test(
      "lists a user's refresh tokens",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ListUserRefreshTokens"]).toEqual("ok");
      }),
    );
  });

  describe("DeleteUserRefreshTokens", () => {
    test(
      "deletes a user's refresh tokens",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["DeleteUserRefreshTokens"]).toEqual("ok");
      }),
    );
  });

  describe("GetRefreshToken", () => {
    test(
      "probe: reads a refresh token that doesn't exist",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["GetRefreshToken"]).toEqual("NotFound");
      }),
    );
  });

  describe("UpdateRefreshToken", () => {
    test(
      "probe: updates a refresh token that doesn't exist",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["UpdateRefreshToken"]).toEqual("NotFound");
      }),
    );
  });

  describe("DeleteRefreshToken", () => {
    test(
      "deletes a refresh token that doesn't exist: Auth0 answers 202",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["DeleteRefreshToken"]).toEqual("ok");
      }),
    );
  });
});
