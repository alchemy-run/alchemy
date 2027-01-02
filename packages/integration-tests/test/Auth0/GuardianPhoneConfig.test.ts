import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianphoneconfig", "live"];

const settings = Effect.all([auth0.getPhoneFactorSettings({}), auth0.getMessageTypes({})]).pipe(
  Effect.map(([code, types]) => ({ ...code, message_types: types.message_types ?? [] })),
);

/**
 * Message types need a tenant phone provider that can send them. The test
 * tenant has none, so `sms`/`voice` are refused; set this on a tenant with
 * a provider that supports both to run the message-type lifecycle.
 */
const hasPhoneProvider = !!process.env.AUTH0_TEST_PHONE_PROVIDER;

test.provider(
  "change the phone code settings, update them, and restore them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      const length = before.otp_length === 8 ? 7 : 8;

      const first = yield* stack.deploy(
        Auth0.GuardianPhoneConfig("PhoneCodes", {
          otpLength: length,
          otpExpirationTime: 120,
          // Managing the current list (no provider: none) changes nothing.
          messageTypes: before.message_types as ("sms" | "voice")[],
        }),
      );
      expect(first.otpLength).toEqual(length);
      expect(first.messageTypes).toEqual(before.message_types);
      expect(first.captured).toEqual(before);
      const changed = {
        otp_length: length,
        otp_expiration_time: 120,
        message_types: before.message_types,
      };
      expect(yield* settled(settings, changed)).toEqual(changed);

      // Only the expiry is managed now: the length is written back.
      const second = yield* stack.deploy(
        Auth0.GuardianPhoneConfig("PhoneCodes", { otpExpirationTime: 240 }),
      );
      expect(second.captured).toEqual({ otp_expiration_time: before.otp_expiration_time });
      const updated = { ...before, otp_expiration_time: 240 };
      expect(yield* settled(settings, updated)).toEqual(updated);

      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider.skipIf(hasPhoneProvider)(
  "a message type the phone provider can't send fails with GuardianPhoneMessageTypeNotSupported",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      const error = yield* stack
        .deploy(Auth0.GuardianPhoneConfig("PhoneCodes", { messageTypes: ["sms"] }))
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "GuardianPhoneMessageTypeNotSupported" });
      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider.skipIf(!hasPhoneProvider)(
  "enable text and voice codes, and restore the message types on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      yield* stack.deploy(Auth0.GuardianPhoneConfig("PhoneCodes", { messageTypes: ["sms"] }));
      const sms = { ...before, message_types: ["sms"] };
      expect(yield* settled(settings, sms)).toEqual(sms);

      yield* stack.deploy(
        Auth0.GuardianPhoneConfig("PhoneCodes", { messageTypes: ["sms", "voice"] }),
      );
      const both = { ...before, message_types: ["sms", "voice"] };
      expect(yield* settled(settings, both)).toEqual(both);

      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
