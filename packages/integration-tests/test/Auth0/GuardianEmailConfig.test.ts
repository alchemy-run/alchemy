import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianemailconfig", "live"];

const settings = auth0.getEmailFactorSettings({});

test.provider(
  "change the email code settings, update them, and restore them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      const length = before.otp_length === 8 ? 7 : 8;

      const first = yield* stack.deploy(
        Auth0.GuardianEmailConfig("EmailCodes", { otpLength: length, otpExpirationTime: 600 }),
      );
      expect(first.otpLength).toEqual(length);
      expect(first.captured).toEqual(before);
      const changed = { otp_length: length, otp_expiration_time: 600 };
      expect(yield* settled(settings, changed)).toEqual(changed);

      // Only the expiry is managed now: the length is written back.
      const second = yield* stack.deploy(
        Auth0.GuardianEmailConfig("EmailCodes", { otpExpirationTime: 900 }),
      );
      expect(second.otpExpirationTime).toEqual(900);
      expect(second.captured).toEqual({ otp_expiration_time: before.otp_expiration_time });
      const updated = { otp_length: before.otp_length, otp_expiration_time: 900 };
      expect(yield* settled(settings, updated)).toEqual(updated);

      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
