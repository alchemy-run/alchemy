import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianpolicy", "live"];

const policies = auth0.getPolicies({});

/** Adaptive MFA turns risk assessment on for the tenant: put it back. */
const keepRiskAssessment = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { enabled } = yield* auth0.getRiskAssessmentsSettings({});
    return yield* body.pipe(
      Effect.ensuring(auth0.updateRiskAssessmentsSettings({ enabled }).pipe(Effect.orDie)),
    );
  });

test.provider(
  "set the MFA policy, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* policies;

      // Client-credentials tokens never use MFA, so the tests' own
      // machine-to-machine app is unaffected.
      const first = yield* stack.deploy(
        Auth0.GuardianPolicy("Mfa", { policies: ["all-applications"] }),
      );
      expect(first.policies).toEqual(["all-applications"]);
      expect(first.captured).toEqual({ policies: before });
      expect(yield* settled(policies, ["all-applications"])).toEqual(["all-applications"]);

      // Adaptive MFA (plan-gated; allowed on the trial).
      const second = yield* stack.deploy(
        Auth0.GuardianPolicy("Mfa", { policies: ["confidence-score"] }),
      );
      expect(second.policies).toEqual(["confidence-score"]);
      // The first capture is kept.
      expect(second.captured).toEqual({ policies: before });
      expect(yield* settled(policies, ["confidence-score"])).toEqual(["confidence-score"]);

      yield* stack.destroy();
      expect(yield* settled(policies, before)).toEqual(before);
    }).pipe(keepRiskAssessment),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
