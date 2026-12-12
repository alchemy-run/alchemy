import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianfactor", "live"];

/** Whether each factor is enabled, by name. */
const factors = auth0
  .getFactors({})
  .pipe(
    Effect.map((list) => Object.fromEntries(list.map((factor) => [factor.name, factor.enabled]))),
  );

test.provider(
  "enable factors, move one to another factor, and restore them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* factors;

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const otp = yield* Auth0.GuardianFactor("Otp", { name: "otp", enabled: true });
          const keys = yield* Auth0.GuardianFactor("Keys", {
            name: "webauthn-roaming",
            enabled: !before["webauthn-roaming"],
          });
          return { otp, keys };
        }),
      );
      expect(first.otp.enabled).toBe(true);
      expect(first.otp.captured).toEqual({ enabled: before.otp });
      expect(first.keys.enabled).toBe(!before["webauthn-roaming"]);
      expect(first.keys.captured).toEqual({ enabled: before["webauthn-roaming"] });

      const want = { ...before, otp: true, "webauthn-roaming": !before["webauthn-roaming"] };
      expect(yield* settled(factors, want)).toEqual(want);

      // Another factor replaces the resource: the old factor is written
      // back and the new one set.
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const otp = yield* Auth0.GuardianFactor("Otp", { name: "otp", enabled: true });
          const keys = yield* Auth0.GuardianFactor("Keys", {
            name: "webauthn-platform",
            enabled: !before["webauthn-platform"],
          });
          return { otp, keys };
        }),
      );
      expect(second.keys.name).toEqual("webauthn-platform");
      expect(second.keys.captured).toEqual({ enabled: before["webauthn-platform"] });
      const moved = { ...before, otp: true, "webauthn-platform": !before["webauthn-platform"] };
      expect(yield* settled(factors, moved)).toEqual(moved);

      yield* stack.destroy();
      expect(yield* settled(factors, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "a factor the tenant is not entitled to fails with GuardianFactorNotEntitled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* factors;
      // Passkey as a second factor needs Auth0 Support to enable it.
      const error = yield* stack
        .deploy(Auth0.GuardianFactor("Passkey", { name: "passkey", enabled: true }))
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "GuardianFactorNotEntitled" });
      yield* stack.destroy();
      expect(yield* settled(factors, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
