import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianconfig", "live"];

const settings = auth0.getGuardianSettings({});

const HOUR = 3600;
const DAY = 24 * HOUR;

test.provider(
  "change the MFA session settings, update them, and restore them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.GuardianConfig("MfaSessions", {
          displayRememberMeCheckbox: !before.display_remember_me_checkbox,
          rememberMeDefaultValue: !before.remember_me_default_value,
          mfaSessionInactivityTimeout: 2 * HOUR,
          mfaSessionOverallTimeout: 3 * DAY,
        }),
      );
      expect(first.mfaSessionInactivityTimeout).toEqual(2 * HOUR);
      expect(first.captured).toEqual(before);

      const changed = {
        display_remember_me_checkbox: !before.display_remember_me_checkbox,
        remember_me_default_value: !before.remember_me_default_value,
        mfa_session_inactivity_timeout: 2 * HOUR,
        mfa_session_overall_timeout: 3 * DAY,
      };
      expect(yield* settled(settings, changed)).toEqual(changed);

      // Update in place; the checkbox settings leave the props and are
      // written back.
      const second = yield* stack.deploy(
        Auth0.GuardianConfig("MfaSessions", {
          mfaSessionInactivityTimeout: 5 * HOUR,
          mfaSessionOverallTimeout: 4 * DAY,
        }),
      );
      expect(second.mfaSessionOverallTimeout).toEqual(4 * DAY);
      expect(second.captured).toEqual({
        mfa_session_inactivity_timeout: before.mfa_session_inactivity_timeout,
        mfa_session_overall_timeout: before.mfa_session_overall_timeout,
      });
      const updated = {
        ...before,
        mfa_session_inactivity_timeout: 5 * HOUR,
        mfa_session_overall_timeout: 4 * DAY,
      };
      expect(yield* settled(settings, updated)).toEqual(updated);

      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
