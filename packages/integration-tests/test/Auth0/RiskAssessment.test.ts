import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:riskassessment", "live"];

/** Both risk assessment endpoints as Auth0 holds them. */
const settings = Effect.all({
  settings: auth0.getRiskAssessmentsSettings({}).pipe(Effect.map((s) => ({ ...s }))),
  newDevice: auth0.getNewDevice({}).pipe(Effect.map((s) => ({ ...s }))),
});

test.provider(
  "set the risk assessment, update it, and restore the captured values on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      // Values that differ from whatever the tenant holds.
      const enabled = !before.settings.enabled;
      const rememberFor = before.newDevice.remember_for === 7 ? 14 : 7;

      const first = yield* stack.deploy(
        Auth0.RiskAssessment("Risk", { enabled, newDevice: { rememberFor } }),
      );
      expect(first.enabled).toBe(enabled);
      expect(first.newDevice).toEqual({ rememberFor });
      expect(first.captured).toEqual({
        settings: { enabled: before.settings.enabled },
        newDevice: { remember_for: before.newDevice.remember_for },
      });
      const set = yield* settings;
      expect(set.settings.enabled).toBe(enabled);
      expect(set.newDevice.remember_for).toEqual(rememberFor);

      // Update the new-device window; `enabled` leaves the props and is
      // written back now.
      const second = yield* stack.deploy(
        Auth0.RiskAssessment("Risk", { newDevice: { rememberFor: 90 } }),
      );
      expect(second.newDevice).toEqual({ rememberFor: 90 });
      expect(second.enabled).toBe(before.settings.enabled);
      const updated = yield* settings;
      expect(updated.settings.enabled).toBe(before.settings.enabled);
      expect(updated.newDevice.remember_for).toEqual(90);

      const provider = yield* Provider.findProvider(Auth0.RiskAssessment);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
