import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import { customDomainsEnabled, exampleDomain, customDomainSlot } from "./customDomain.ts";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:universallogintemplate", "live"];

const page = (header: string) =>
  `<!DOCTYPE html><html lang="{{locale}}"><head>{%- auth0:head -%}</head><body class="_widget-auto-layout"><header>${header}</header>{%- auth0:widget -%}</body></html>`;

/** The tenant's template body, or `null` when it has none. */
const currentTemplate = auth0.getUniversalLogin({}).pipe(
  Effect.map((response) => (typeof response === "string" ? response : (response.body ?? null))),
  Effect.catchTag("UniversalLoginTemplateNotFound", () => Effect.succeed(null)),
);

test.provider.skipIf(customDomainsEnabled)(
  "a tenant without a custom domain fails with CustomDomainRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(Auth0.UniversalLoginTemplate("LoginPage", { template: page("Probe") }))
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "CustomDomainRequired" });
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider.skipIf(!customDomainsEnabled)(
  "set, update and restore the page template on a tenant with a custom domain",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = exampleDomain("ul", stack.stage);

      const app = (template: string) =>
        Effect.gen(function* () {
          const login = yield* Auth0.CustomDomain("Login", { domain });
          return yield* Auth0.UniversalLoginTemplate("LoginPage", {
            customDomain: login.domain,
            template,
          });
        });

      // The domain alone first, to read the template from before the test.
      yield* stack.deploy(Auth0.CustomDomain("Login", { domain }));
      const before = yield* currentTemplate;

      const first = yield* stack.deploy(app(page("Acme")));
      expect(first.template).toEqual(page("Acme"));
      expect(first.captured).toEqual(before);
      expect(yield* currentTemplate).toEqual(page("Acme"));

      const second = yield* stack.deploy(app(page("Acme Corp")));
      expect(second.captured).toEqual(before);
      expect(yield* currentTemplate).toEqual(page("Acme Corp"));

      // Destroy writes the template back before the domain is deleted.
      yield* stack.deploy(Auth0.CustomDomain("Login", { domain }));
      expect(yield* currentTemplate).toEqual(before);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive: ["auth0:tenant", customDomainSlot] },
);
