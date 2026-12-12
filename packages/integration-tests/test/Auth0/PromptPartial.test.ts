import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { customDomainsEnabled, exampleDomain, customDomainSlot } from "./customDomain.ts";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:promptpartial", "live"];

const TEMPLATE =
  '<!DOCTYPE html><html lang="{{locale}}"><head>{%- auth0:head -%}</head><body class="_widget-auto-layout">{%- auth0:widget -%}</body></html>';

const partials = (text: string) => ({
  signup: { "form-content-end": `<p>${text}</p>` },
});

const currentPartials = auth0
  .getPartials({ prompt: "signup" })
  .pipe(Effect.map((found) => ({ ...found }) as Record<string, unknown>));

test.provider.skipIf(customDomainsEnabled)(
  "a tenant without a custom domain fails with CustomDomainRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* currentPartials;
      const error = yield* stack
        .deploy(
          Auth0.PromptPartial("SignupTerms", {
            prompt: "signup",
            partials: partials("By signing up you accept the terms."),
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "CustomDomainRequired" });
      yield* stack.destroy();
      expect(yield* currentPartials).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider.skipIf(!customDomainsEnabled)(
  "set, update and restore a prompt's partials on a tenant with a page template",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = exampleDomain("partials", stack.stage);

      // Partials need a custom domain and a page template: deploy them first.
      const base = Effect.gen(function* () {
        const login = yield* Auth0.CustomDomain("Login", { domain });
        yield* Auth0.UniversalLoginTemplate("LoginPage", {
          customDomain: login.domain,
          template: TEMPLATE,
        });
        return login;
      });
      yield* stack.deploy(base);
      const before = yield* currentPartials;

      const app = (text: string) =>
        Effect.gen(function* () {
          const login = yield* base;
          return yield* Auth0.PromptPartial("SignupTerms", {
            prompt: "signup",
            customDomain: login.domain,
            partials: partials(text),
          });
        });

      const first = yield* stack.deploy(app("Accept the terms."));
      expect(first.prompt).toEqual("signup");
      expect(first.captured).toEqual(before);
      expect(yield* currentPartials).toEqual(partials("Accept the terms."));

      yield* stack.deploy(app("Accept the new terms."));
      expect(yield* currentPartials).toEqual(partials("Accept the new terms."));

      // Removing the partials writes back the ones from before the test.
      yield* stack.deploy(base);
      expect(yield* currentPartials).toEqual(before);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive: ["auth0:tenant", customDomainSlot] },
);
