import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:promptrendering", "live"];

/**
 * Auth0 accepts rendering changes only on a tenant with a verified custom
 * domain: 403 `operation_not_supported` "This feature requires at least one
 * custom domain to be configured for the tenant." without one, and "…to be
 * in verified status for the tenant." with only unverified ones (observed
 * 2026-12-11). Verifying needs DNS the test controls, so the lifecycle
 * uses a domain already verified on the tenant: set
 * `AUTH0_TEST_VERIFIED_CUSTOM_DOMAIN=1` to run it.
 */
const hasCustomDomain = !!process.env.AUTH0_TEST_VERIFIED_CUSTOM_DOMAIN;

/** The screen's rendering settings, without the identity fields. */
const renderingOf = auth0
  .getRendering({ prompt: "login-id", screen: "login-id" })
  .pipe(Effect.map(({ tenant: _t, prompt: _p, screen: _s, ...settings }) => settings));

test.provider.skipIf(hasCustomDomain)(
  "a tenant without a custom domain fails with CustomDomainRequired and stays unchanged",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* renderingOf;
      const error = yield* stack
        .deploy(
          Auth0.PromptRendering("LoginId", {
            prompt: "login-id",
            screen: "login-id",
            renderingMode: "standard",
            defaultHeadTagsDisabled: false,
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "CustomDomainRequired" });
      yield* stack.destroy();
      expect(yield* renderingOf).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider.skipIf(!hasCustomDomain)(
  "render a screen with ACUL, update it, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* renderingOf;

      yield* stack.deploy(
        Auth0.PromptRendering("LoginId", {
          prompt: "login-id",
          screen: "login-id",
          renderingMode: "advanced",
          contextConfiguration: ["branding.settings", "screen.texts"],
          headTags: [
            { tag: "script", attributes: { src: "https://example.com/login.js", defer: true } },
          ],
        }),
      );
      const advanced = yield* renderingOf;
      expect(advanced.rendering_mode).toEqual("advanced");
      expect(advanced.context_configuration).toEqual(["branding.settings", "screen.texts"]);
      expect(advanced.head_tags?.[0]?.attributes?.src).toEqual("https://example.com/login.js");

      yield* stack.deploy(
        Auth0.PromptRendering("LoginId", {
          prompt: "login-id",
          screen: "login-id",
          renderingMode: "advanced",
          contextConfiguration: ["branding.settings"],
          headTags: [
            { tag: "script", attributes: { src: "https://example.com/login-v2.js", defer: true } },
          ],
        }),
      );
      const updated = yield* renderingOf;
      expect(updated.context_configuration).toEqual(["branding.settings"]);
      expect(updated.head_tags?.[0]?.attributes?.src).toEqual("https://example.com/login-v2.js");

      const provider = yield* Provider.findProvider(Auth0.PromptRendering);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      const after = yield* settled(renderingOf, before);
      expect(after.rendering_mode ?? "standard").toEqual(before.rendering_mode ?? "standard");
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
