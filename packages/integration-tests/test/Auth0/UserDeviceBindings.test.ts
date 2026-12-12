import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import UserDevicesAction from "./fixtures/user-devices-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];
const scenario = "user-devices";

const Stack = Alchemy.Stack(
  "Auth0UserDeviceBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("UserDevices", [scenario]);
    yield* UserDevicesAction;
    return {
      domain: apps[scenario].domain,
      audience: api.identifier,
      clientId: apps[scenario].clientId,
      clientSecret: apps[scenario].clientSecret,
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

// Cleanup after a failed hook. The scenario creates no runtime data: it
// only calls with IDs that don't exist.
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

describe("Auth0 user device, session revoke and consent key bindings", { tags }, () => {
  test(
    "the scenario ran",
    Effect.gen(function* () {
      const { run } = yield* fixture;
      expect(run.error).toBeUndefined();
    }),
  );

  describe("CreateDeviceCredential", () => {
    test(
      "probe: a client-credentials token has no user to register a device for: NotFound",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["CreateDeviceCredential"]).toEqual("NotFound");
      }),
    );
  });

  describe("ListDeviceCredentials", () => {
    test(
      "lists a user's device credentials",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ListDeviceCredentials"]).toEqual("ok");
      }),
    );
  });

  describe("DeleteDeviceCredential", () => {
    test(
      "deletes a device credential that doesn't exist: Auth0 answers 204",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["DeleteDeviceCredential"]).toEqual("ok");
      }),
    );
  });

  describe("GetUserConsentSigningKey", () => {
    test.skipIf(!!process.env.AUTH0_TEST_CONSENT_SIGNING_KEYS)(
      "probe: refused with ConsentSigningKeysNotEnabled where the Early Access feature is off",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["GetUserConsentSigningKey"]).toEqual(
          "ConsentSigningKeysNotEnabled: This feature is not enabled for this tenant.",
        );
      }),
    );
  });

  describe("GetUserConsentSigningKey", () => {
    test.skipIf(!process.env.AUTH0_TEST_CONSENT_SIGNING_KEYS)(
      "reads a key that doesn't exist (Early Access, AUTH0_TEST_CONSENT_SIGNING_KEYS=1)",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["GetUserConsentSigningKey"]).toEqual("NotFound");
      }),
    );
  });

  describe("ListUserConsentSigningKeys", () => {
    test.skipIf(!!process.env.AUTH0_TEST_CONSENT_SIGNING_KEYS)(
      "probe: refused with ConsentSigningKeysNotEnabled where the Early Access feature is off",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ListUserConsentSigningKeys"]).toEqual(
          "ConsentSigningKeysNotEnabled: This feature is not enabled for this tenant.",
        );
      }),
    );
  });

  describe("ListUserConsentSigningKeys", () => {
    test.skipIf(!process.env.AUTH0_TEST_CONSENT_SIGNING_KEYS)(
      "lists a missing user's keys (Early Access, AUTH0_TEST_CONSENT_SIGNING_KEYS=1)",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["ListUserConsentSigningKeys"]).toEqual("NotFound");
      }),
    );
  });

  describe("DeleteUserConsentSigningKey", () => {
    test.skipIf(!!process.env.AUTH0_TEST_CONSENT_SIGNING_KEYS)(
      "probe: refused with ConsentSigningKeysNotEnabled where the Early Access feature is off",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["DeleteUserConsentSigningKey"]).toEqual(
          "ConsentSigningKeysNotEnabled: This feature is not enabled for this tenant.",
        );
      }),
    );
  });

  describe("DeleteUserConsentSigningKey", () => {
    test.skipIf(!process.env.AUTH0_TEST_CONSENT_SIGNING_KEYS)(
      "deletes a key that doesn't exist (Early Access, AUTH0_TEST_CONSENT_SIGNING_KEYS=1)",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["DeleteUserConsentSigningKey"]).toEqual("NotFound");
      }),
    );
  });

  describe("RevokeSession", () => {
    test(
      "probe: revokes a session that doesn't exist",
      Effect.gen(function* () {
        const { run } = yield* fixture;
        expect(run.error).toBeUndefined();
        expect(run.result?.["RevokeSession"]).toEqual("NotFound");
      }),
    );
  });
});
