import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:botdetection", "live"];

const settings = auth0.getBotDetection({});

test.provider(
  "change bot detection, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.BotDetection("Bots", {
          level: "high",
          challengePasswordPolicy: "when_risky",
          allowlist: ["203.0.113.7"],
          monitoringModeEnabled: true,
        }),
      );
      expect(first.level).toEqual("high");
      expect(first.captured).toEqual({
        bot_detection_level: before.bot_detection_level,
        challenge_password_policy: before.challenge_password_policy,
        allowlist: before.allowlist,
        monitoring_mode_enabled: before.monitoring_mode_enabled,
      });

      const changed = yield* settings;
      expect(changed.bot_detection_level).toEqual("high");
      expect(changed.challenge_password_policy).toEqual("when_risky");
      expect(changed.allowlist).toEqual(["203.0.113.7"]);
      expect(changed.monitoring_mode_enabled).toBe(true);

      // Update in place; monitoring mode leaves the props and is written back.
      yield* stack.deploy(
        Auth0.BotDetection("Bots", {
          level: "low",
          challengePasswordPolicy: "always",
          challengePasswordResetPolicy: "when_risky",
          allowlist: ["203.0.113.7"],
        }),
      );
      const updated = yield* settings;
      expect(updated.bot_detection_level).toEqual("low");
      expect(updated.challenge_password_policy).toEqual("always");
      expect(updated.challenge_password_reset_policy).toEqual("when_risky");
      expect(updated.monitoring_mode_enabled).toEqual(before.monitoring_mode_enabled);

      // Destroy writes the captured values back.
      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
