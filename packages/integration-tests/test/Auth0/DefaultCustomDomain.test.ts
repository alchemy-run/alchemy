import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  CUSTOM_DOMAIN_ZONE,
  cardOnFile,
  customDomainsEnabled,
  customDomainZoneEnabled,
  exampleDomain,
  labelOf,
  customDomainSlot,
} from "./customDomain.ts";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:defaultcustomdomain", "live"];

const currentDefault = auth0.getDefault({}).pipe(Effect.map((found) => found.domain));

test.provider(
  "keep the canonical domain as the default and leave it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* currentDefault;

      const deployed = yield* stack.deploy(
        Auth0.DefaultCustomDomain("Default", { domain: before }),
      );
      expect(deployed.domain).toEqual(before);
      expect(deployed.captured).toEqual(before);
      expect(yield* currentDefault).toEqual(before);

      // Redeploying the same default plans no change.
      const again = yield* stack.deploy(Auth0.DefaultCustomDomain("Default", { domain: before }));
      expect(again.captured).toEqual(before);

      yield* stack.destroy();
      expect(yield* currentDefault).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider.skipIf(cardOnFile)(
  "changing the default without a verified credit card fails with VerifiedCreditCardRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* currentDefault;
      const error = yield* stack
        .deploy(
          Auth0.DefaultCustomDomain("Default", { domain: exampleDomain("default", stack.stage) }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "VerifiedCreditCardRequired" });
      yield* stack.destroy();
      expect(yield* currentDefault).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

const zoned = Test.make({
  limit: auth0Api,
  providers: Layer.mergeAll(Auth0.providers(), Cloudflare.providers()),
});

zoned.test.provider.skipIf(!(customDomainsEnabled && customDomainZoneEnabled))(
  "make a verified custom domain the default and restore the canonical one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* currentDefault;
      const { accountId } = yield* yield* CloudflareEnvironment;
      const zone = yield* findZoneByName({ accountId, name: CUSTOM_DOMAIN_ZONE });
      if (!zone) return yield* Effect.die(new Error(`zone "${CUSTOM_DOMAIN_ZONE}" not found`));
      const domain = `auth0-default-${labelOf(stack.stage)}.${CUSTOM_DOMAIN_ZONE}`;

      const verified = (waitForVerification: boolean) =>
        Effect.gen(function* () {
          const login = yield* Auth0.CustomDomain("Login", { domain, waitForVerification });
          yield* Cloudflare.DNS.Record("LoginCname", {
            zoneId: zone.id,
            name: domain,
            type: "CNAME",
            content: Output.map(
              login.verificationRecords,
              (records) => records.find((record) => record.type === "CNAME")?.value ?? "",
            ) as unknown as string,
            proxied: false,
            ttl: 60,
          });
          return login;
        });

      yield* stack.deploy(verified(false));
      yield* stack.deploy(verified(true));
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const login = yield* verified(true);
          return yield* Auth0.DefaultCustomDomain("Default", { domain: login.domain });
        }),
      );
      expect(deployed.captured).toEqual(before);
      expect(yield* currentDefault).toEqual(domain);

      yield* stack.destroy();
      expect(yield* currentDefault).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: ["auth0:tenant", customDomainSlot] },
);
