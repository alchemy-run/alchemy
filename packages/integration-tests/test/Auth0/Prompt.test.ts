import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:prompt", "live"];

/** The Universal Login settings as Auth0 holds them. */
const settingsOf = auth0.getPrompts({}).pipe(
  Effect.map((settings) => ({
    universal_login_experience: settings.universal_login_experience,
    identifier_first: settings.identifier_first,
    webauthn_platform_first_factor: settings.webauthn_platform_first_factor,
  })),
);

test.provider(
  "set Universal Login settings, update them, and restore the captured values on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settingsOf;

      const first = yield* stack.deploy(
        Auth0.Prompt("Prompt", {
          universalLoginExperience: "new",
          identifierFirst: true,
          webauthnPlatformFirstFactor: true,
        }),
      );
      expect(first.identifierFirst).toBe(true);
      expect(first.webauthnPlatformFirstFactor).toBe(true);
      expect(yield* settingsOf).toEqual({
        universal_login_experience: "new",
        identifier_first: true,
        webauthn_platform_first_factor: true,
      });

      // Update in place; the flag dropped from the props is written back now.
      const second = yield* stack.deploy(
        Auth0.Prompt("Prompt", { universalLoginExperience: "new", identifierFirst: false }),
      );
      expect(second.identifierFirst).toBe(false);
      expect(second.webauthnPlatformFirstFactor).toBeUndefined();
      const updated = yield* settingsOf;
      expect(updated.identifier_first).toBe(false);
      expect(updated.webauthn_platform_first_factor).toEqual(before.webauthn_platform_first_factor);

      const provider = yield* Provider.findProvider(Auth0.Prompt);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* settingsOf).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
