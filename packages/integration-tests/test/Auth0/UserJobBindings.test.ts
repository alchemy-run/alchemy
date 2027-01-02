import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { distilled, runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import UserJobsAction, { JobsConnection } from "./fixtures/user-jobs-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];
const scenario = "user-jobs";

const Stack = Alchemy.Stack(
  "Auth0UserJobBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("UserJobs", [scenario]);
    const connection = yield* JobsConnection;
    yield* UserJobsAction;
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

describe("Auth0 user job bindings", { tags }, () => {
  test(
    "the scenario ran",
    Effect.gen(function* () {
      const { run } = yield* fixture;
      expect(run.error).toBeUndefined();
    }),
  );

  describe("ImportUsers", () => {
    test(
      "imports a user into the bound connection",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ImportUsers"]).toEqual("ok");
      }),
    );
  });

  describe("ExportUsers", () => {
    test(
      "exports the bound connection's users",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ExportUsers"]).toEqual("ok");
      }),
    );
  });

  describe("GetJob", () => {
    test(
      "reads a job",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["GetJob"]).toEqual("ok");
      }),
    );
  });

  describe("GetJob", () => {
    test(
      "reads the import job until it completes",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["importStatus"]).toEqual("completed");
      }),
    );
  });

  describe("GetJobErrors", () => {
    test(
      "reads an import job's errors",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["GetJobErrors"]).toEqual("ok");
      }),
    );
  });

  describe("GetUserBlocksByIdentifier", () => {
    test(
      "reads an address's blocks",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["GetUserBlocksByIdentifier"]).toEqual("ok");
      }),
    );
  });

  describe("UnblockUserByIdentifier", () => {
    test(
      "clears an address's blocks",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["UnblockUserByIdentifier"]).toEqual("ok");
      }),
    );
  });
});
