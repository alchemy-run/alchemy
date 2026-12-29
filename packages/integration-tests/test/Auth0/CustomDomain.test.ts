import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import {
  cardOnFile,
  CUSTOM_DOMAIN_ZONE,
  customDomainsEnabled,
  customDomainZoneEnabled,
  exampleDomain,
  labelOf,
  specialUseDomain,
  customDomainSlot,
} from "./customDomain.ts";
import { auth0Api } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:customdomain", "live"];

const entitled = customDomainsEnabled;
const withZone = customDomainZoneEnabled;
const ZONE = CUSTOM_DOMAIN_ZONE;

const domainOf = (stage: string) => exampleDomain("login", stage);

const waitUntilGone = (customDomainId: string) =>
  auth0.getCustomDomain({ id: customDomainId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("CustomDomainNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider.skipIf(cardOnFile)(
  "an account without a verified credit card fails with VerifiedCreditCardRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(Auth0.CustomDomain("Login", { domain: domainOf(stack.stage) }))
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "VerifiedCreditCardRequired" });
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!cardOnFile)(
  "an IANA special-use name fails with CustomDomainNameProhibited",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(Auth0.CustomDomain("Login", { domain: specialUseDomain(stack.stage) }))
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "CustomDomainNameProhibited" });
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!entitled)(
  "create, update and delete an unverified custom domain",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainOf(stack.stage);

      const first = yield* stack.deploy(
        Auth0.CustomDomain("Login", {
          domain,
          metadata: { team: "identity", env: "test" },
        }),
      );
      const { customDomainId } = first;
      expect(customDomainId).toMatch(/^cd_/);
      expect(first.domain).toEqual(domain);
      expect(first.type).toEqual("auth0_managed_certs");
      expect(first.status).toEqual("pending_verification");
      expect(first.metadata).toEqual({ team: "identity", env: "test" });
      // Auth0 answers the method as `CNAME`, not the `cname` its schema says.
      expect(first.verificationRecords).toEqual([
        { type: "CNAME", name: domain, value: expect.any(String) },
      ]);
      expect(first.verificationRecords[0]!.value.length).toBeGreaterThan(0);

      const fetched = yield* auth0.getCustomDomain({ id: customDomainId });
      expect(fetched.domain).toEqual(domain);
      expect(fetched.domain_metadata?.team).toEqual("identity");
      expect(fetched.domain_metadata?.[Auth0.customDomainMetadataKeys.id]).toEqual("Login");
      expect(fetched.domain_metadata?.[Auth0.customDomainMetadataKeys.stage]).toBeDefined();

      // Update in place: TLS policy and metadata (drop
      // `env`, add `tier`).
      const second = yield* stack.deploy(
        Auth0.CustomDomain("Login", {
          domain,
          tlsPolicy: "recommended",
          metadata: { team: "identity", tier: "gold" },
        }),
      );
      expect(second.customDomainId).toEqual(customDomainId);
      expect(second.metadata).toEqual({ team: "identity", tier: "gold" });
      const refetched = yield* auth0.getCustomDomain({ id: customDomainId });
      expect(refetched.tls_policy).toEqual("recommended");
      expect(refetched.domain_metadata?.env).toBeUndefined();
      expect(refetched.domain_metadata?.tier).toEqual("gold");
      expect(refetched.domain_metadata?.[Auth0.customDomainMetadataKeys.id]).toEqual("Login");

      const provider = yield* Provider.findProvider(Auth0.CustomDomain);
      const listed = yield* provider.list();
      expect(listed.some((found) => found.customDomainId === customDomainId)).toBe(true);
      yield* expectFound(Auth0.CustomDomain.lookup({ domain }), second, {
        ignore: ["verificationRecords", "certificateStatus"],
      });

      // Another certificate type under the same domain: the old one goes
      // first, or the replacement would find it by its domain and take it.
      const third = yield* stack.deploy(
        Auth0.CustomDomain("Login", { domain, type: "self_managed_certs" }),
      );
      expect(third.customDomainId).not.toEqual(customDomainId);
      expect(third.type).toEqual("self_managed_certs");
      expect(yield* waitUntilGone(customDomainId)).toEqual("gone");
      expect((yield* auth0.getCustomDomain({ id: third.customDomainId })).domain).toEqual(domain);

      yield* stack.destroy();
      expect(yield* waitUntilGone(third.customDomainId)).toEqual("gone");
    }),
  { tags, timeout: 120_000, exclusive: customDomainSlot },
);

const zoned = Test.make({
  limit: auth0Api,
  providers: Layer.mergeAll(Auth0.providers(), Cloudflare.providers()),
});

zoned.test.provider.skipIf(!(entitled && withZone))(
  "verify a custom domain through a Cloudflare CNAME",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { accountId } = yield* yield* CloudflareEnvironment;
      const zone = yield* findZoneByName({ accountId, name: ZONE });
      if (!zone) return yield* Effect.die(new Error(`zone "${ZONE}" not found`));
      const domain = `auth0-${labelOf(stack.stage)}.${ZONE}`;

      const app = (waitForVerification: boolean) =>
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

      // First the domain and its record, then wait for verification.
      const pending = yield* stack.deploy(app(false));
      expect(pending.verificationRecords.some((record) => record.type === "CNAME")).toBe(true);
      const ready = yield* stack.deploy(app(true));
      expect(ready.status).toEqual("ready");

      yield* stack.destroy();
      expect(yield* waitUntilGone(ready.customDomainId)).toEqual("gone");
    }),
  { tags, timeout: 120_000, exclusive: customDomainSlot },
);
