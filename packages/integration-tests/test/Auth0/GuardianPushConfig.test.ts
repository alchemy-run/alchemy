import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { FAKE_APNS_BUNDLE_ID, FAKE_APNS_P12 } from "./fixtures/guardian-apns.ts";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianpushconfig", "live"];

const settings = Effect.all({
  provider: auth0.getPnProviders({}).pipe(Effect.map((selected) => selected.provider)),
  apns: auth0.getApns({}),
  // Auth0 answers no fields before SNS was ever set, and nulls once cleared.
  sns: auth0
    .getSns({})
    .pipe(
      Effect.map((sns) =>
        Object.fromEntries(Object.entries(sns).filter(([, value]) => value !== null)),
      ),
    ),
});

// Syntactically valid, obviously fake credentials: Auth0 doesn't check SNS
// or legacy FCM keys, and the APNs certificate is self-signed.
const SNS_ACCESS_KEY_ID = "AKIAALCHEMYTEST00000";
// Auth0 takes at most 40 characters, as AWS secret keys have.
const SNS_SECRET = "alchemy-test-not-a-real-aws-secret-00000";
const FCM_KEY = "alchemy-test-not-a-real-fcm-server-key-0";
const SNS = {
  awsAccessKeyId: SNS_ACCESS_KEY_ID,
  awsSecretAccessKey: Redacted.make(SNS_SECRET),
  awsRegion: "us-east-1",
  snsApnsPlatformApplicationArn: "arn:aws:sns:us-east-1:123456789012:app/APNS/alchemy-test",
  snsGcmPlatformApplicationArn: "arn:aws:sns:us-east-1:123456789012:app/GCM/alchemy-test",
};

test.provider(
  "configure push delivery, rotate credentials, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.GuardianPushConfig("Push", {
          provider: "sns",
          sns: SNS,
          apns: {
            bundleId: FAKE_APNS_BUNDLE_ID,
            p12: Redacted.make(FAKE_APNS_P12),
            sandbox: true,
          },
          fcm: { serverKey: Redacted.make(FCM_KEY) },
        }),
      );
      expect(first.provider).toEqual("sns");
      expect(first.apns).toEqual({ bundleId: FAKE_APNS_BUNDLE_ID, sandbox: true });
      expect(first.sns?.awsAccessKeyId).toEqual(SNS_ACCESS_KEY_ID);
      expect(first.secretsHash).toBeDefined();
      // Credentials are never stored, only their hash.
      const stored = JSON.stringify(first);
      for (const secret of [SNS_SECRET, FCM_KEY, FAKE_APNS_P12.slice(0, 64)]) {
        expect(stored).not.toContain(secret);
      }
      expect(first.captured.provider).toEqual(before.provider);

      // APNs reads as enabled once it holds a certificate.
      const changed = {
        provider: "sns",
        apns: { bundle_id: FAKE_APNS_BUNDLE_ID, sandbox: true, enabled: true },
        sns: {
          aws_access_key_id: SNS_ACCESS_KEY_ID,
          aws_region: "us-east-1",
          sns_apns_platform_application_arn: SNS.snsApnsPlatformApplicationArn,
          sns_gcm_platform_application_arn: SNS.snsGcmPlatformApplicationArn,
        },
      };
      expect(yield* settled(settings, changed)).toEqual(changed);

      // Deliver directly; SNS leaves the props and is cleared (it was empty
      // before), APNs moves to production, and the FCM key rotates.
      const second = yield* stack.deploy(
        Auth0.GuardianPushConfig("Push", {
          provider: "direct",
          apns: {
            bundleId: FAKE_APNS_BUNDLE_ID,
            p12: Redacted.make(FAKE_APNS_P12),
            sandbox: false,
          },
          fcm: { serverKey: Redacted.make(`${FCM_KEY.slice(0, -1)}1`) },
        }),
      );
      expect(second.secretsHash).not.toEqual(first.secretsHash);
      expect(second.captured).not.toHaveProperty("sns");
      const updated = {
        provider: "direct",
        apns: { bundle_id: FAKE_APNS_BUNDLE_ID, sandbox: false, enabled: true },
        sns: before.sns,
      };
      expect(yield* settled(settings, updated)).toEqual(updated);

      // Destroy writes the provider back and clears APNs (empty before).
      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "FCM v1 credentials Google rejects fail with GuardianFcmCredentialsInvalid",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      const error = yield* stack
        .deploy(
          Auth0.GuardianPushConfig("Push", {
            fcmv1: {
              serverCredentials: Redacted.make(
                JSON.stringify({ type: "service_account", project_id: "alchemy-example" }),
              ),
            },
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "GuardianFcmCredentialsInvalid" });
      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
