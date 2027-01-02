import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:branding", "live"];

/**
 * The branding as Auth0 holds it. A tenant whose branding was never written
 * answers an empty `logo_url`, and leaves the field out once it was: both
 * mean no logo.
 */
const brandingOf = auth0
  .getBranding({})
  .pipe(
    Effect.map((branding) =>
      Object.fromEntries(Object.entries(branding).filter(([, value]) => value !== "")),
    ),
  );

test.provider(
  "set the branding, update it, and restore the captured values on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* brandingOf;

      const first = yield* stack.deploy(
        Auth0.Branding("Branding", {
          colors: { primary: "#0059D6", pageBackground: "#F5F5F5" },
          logoUrl: "https://alchemy.run/alchemy-logo-dark.svg",
          faviconUrl: "https://alchemy.run/favicon.ico",
        }),
      );
      expect(first.colors).toEqual({ primary: "#0059D6", pageBackground: "#F5F5F5" });
      expect(first.logoUrl).toEqual("https://alchemy.run/alchemy-logo-dark.svg");
      const set = yield* brandingOf;
      expect(set.colors).toEqual({ primary: "#0059D6", page_background: "#F5F5F5" });
      expect(set.logo_url).toEqual("https://alchemy.run/alchemy-logo-dark.svg");
      expect(set.favicon_url).toEqual("https://alchemy.run/favicon.ico");

      // Update in place; the favicon dropped from the props is written back now.
      const second = yield* stack.deploy(
        Auth0.Branding("Branding", {
          colors: { primary: "#FF5500", pageBackground: "#F5F5F5" },
          logoUrl: "https://alchemy.run/alchemy-logo-light.svg",
        }),
      );
      expect(second.colors?.primary).toEqual("#FF5500");
      expect(second.faviconUrl).toBeUndefined();
      const updated = yield* brandingOf;
      expect(updated.colors).toEqual({ primary: "#FF5500", page_background: "#F5F5F5" });
      expect(updated.logo_url).toEqual("https://alchemy.run/alchemy-logo-light.svg");
      expect(updated.favicon_url).toEqual(before.favicon_url);

      const provider = yield* Provider.findProvider(Auth0.Branding);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* brandingOf).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
