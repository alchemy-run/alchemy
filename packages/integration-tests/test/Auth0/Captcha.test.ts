import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:captcha", "live"];

const settings = auth0.getCaptcha({});

// hCaptcha's published test keys: no third-party account needed.
const HCAPTCHA_SITE_KEY = "10000000-ffff-ffff-ffff-000000000001";
const HCAPTCHA_SECRET = "0x0000000000000000000000000000000000000000";

test.provider(
  "configure CAPTCHA providers, rotate a secret, and restore them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.Captcha("Captcha", {
          activeProviderId: "simple_captcha",
          authChallenge: { failOpen: true },
          hcaptcha: { siteKey: HCAPTCHA_SITE_KEY, secret: Redacted.make(HCAPTCHA_SECRET) },
        }),
      );
      expect(first.activeProviderId).toEqual("simple_captcha");
      expect(first.authChallenge).toEqual({ failOpen: true });
      expect(first.siteKeys.hcaptcha).toEqual(HCAPTCHA_SITE_KEY);
      expect(first.secretsHash).toBeDefined();
      // The secret is never stored, only its hash.
      expect(JSON.stringify(first)).not.toContain(HCAPTCHA_SECRET);
      expect(first.captured).toEqual({
        active_provider_id: before.active_provider_id,
        auth_challenge: { fail_open: before.auth_challenge?.fail_open },
        hcaptcha: before.hcaptcha,
      });

      const changed = yield* settings;
      expect(changed.active_provider_id).toEqual("simple_captcha");
      expect(changed.auth_challenge?.fail_open).toBe(true);
      expect(changed.hcaptcha?.site_key).toEqual(HCAPTCHA_SITE_KEY);

      // Rotate the secret and make hCaptcha active; Auth0's challenge leaves
      // the props and is written back.
      const second = yield* stack.deploy(
        Auth0.Captcha("Captcha", {
          activeProviderId: "hcaptcha",
          hcaptcha: {
            siteKey: HCAPTCHA_SITE_KEY,
            secret: Redacted.make(`${HCAPTCHA_SECRET.slice(0, -1)}1`),
          },
        }),
      );
      expect(second.secretsHash).not.toEqual(first.secretsHash);
      const updated = yield* settings;
      expect(updated.active_provider_id).toEqual("hcaptcha");
      expect(updated.auth_challenge?.fail_open).toEqual(before.auth_challenge?.fail_open);
      expect(updated.hcaptcha?.site_key).toEqual(HCAPTCHA_SITE_KEY);

      // Destroy writes the captured values back and clears the hCaptcha
      // block, which was empty before.
      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
