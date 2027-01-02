import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:organizationdiscoverydomain", "live"];

/** An out-of-band call, retried while other suites drain the tenant's rate limit. */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

/**
 * The organization's discovery domains as Auth0 lists them, as sorted
 * `<domain> <status> <routes users>` strings. Auth0's discovery domain
 * reads are eventually consistent.
 */
const domainsOf = (organizationId: string) =>
  distilled(
    auth0.getDiscoveryDomains.items({ id: organizationId, take: 50 }).pipe(
      Stream.runCollect,
      Effect.map((domains) =>
        Array.from(domains)
          .map(
            (domain) =>
              `${domain.domain} ${domain.status} ${domain.use_for_organization_discovery ?? true}`,
          )
          .sort(),
      ),
    ),
  );

/** Check the domains once Auth0's eventually consistent list has caught up. */
const expectDomains = (organizationId: string, expected: string[]) =>
  Effect.gen(function* () {
    expect(yield* settled(domainsOf(organizationId), expected)).toEqual(expected);
  });

/** An organization (deployed in every step) and one discovery domain. */
const app = (props: Omit<Auth0.OrganizationDiscoveryDomainProps, "organizationId">) =>
  Effect.gen(function* () {
    const org = yield* Auth0.Organization("Org", { displayName: "Discovery" });
    const domain = yield* Auth0.OrganizationDiscoveryDomain("Domain", {
      organizationId: org.organizationId,
      ...props,
    });
    return { org, domain };
  });

test.provider(
  "add a discovery domain, verify it and stop routing, replace it on a new domain, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Auth0 stores the domain lowercased; a new domain is pending and routes users.
      const first = yield* stack.deploy(app({ domain: "Acme.Example.com" }));
      const { organizationId } = first.org;
      const { discoveryDomainId } = first.domain;
      expect(discoveryDomainId.startsWith("ord_")).toBe(true);
      expect(first.domain).toMatchObject({
        organizationId,
        domain: "acme.example.com",
        status: "pending",
        useForOrganizationDiscovery: true,
      });
      expect(first.domain.verificationHost).toEqual(
        `_ss-verification.${organizationId}.acme.example.com`,
      );
      expect(first.domain.verificationTxt.length).toBeGreaterThan(0);
      yield* expectDomains(organizationId, ["acme.example.com pending true"]);

      // Redeploying unchanged keeps the domain (the case of the name doesn't matter).
      const same = yield* stack.deploy(app({ domain: "acme.example.com" }));
      expect(same.domain).toEqual(first.domain);

      // Update in place: mark it verified and stop routing users through it.
      const second = yield* stack.deploy(
        app({ domain: "acme.example.com", status: "verified", useForOrganizationDiscovery: false }),
      );
      expect(second.domain.discoveryDomainId).toEqual(discoveryDomainId);
      expect(second.domain.status).toEqual("verified");
      expect(second.domain.useForOrganizationDiscovery).toEqual(false);
      yield* expectDomains(organizationId, ["acme.example.com verified false"]);

      // Props left out: the status stays, routing goes back to Auth0's default.
      const third = yield* stack.deploy(app({ domain: "acme.example.com" }));
      expect(third.domain.discoveryDomainId).toEqual(discoveryDomainId);
      expect(third.domain.status).toEqual("verified");
      expect(third.domain.useForOrganizationDiscovery).toEqual(true);
      yield* expectDomains(organizationId, ["acme.example.com verified true"]);

      // A new domain replaces the discovery domain: the old one is deleted.
      const fourth = yield* stack.deploy(app({ domain: "acme.example.org" }));
      expect(fourth.domain.discoveryDomainId).not.toEqual(discoveryDomainId);
      expect(fourth.domain.status).toEqual("pending");
      yield* expectDomains(organizationId, ["acme.example.org pending true"]);

      // `list` walks the organizations Alchemy created.
      const provider = yield* Provider.findProvider(Auth0.OrganizationDiscoveryDomain);
      const listed = yield* provider.list();
      expect(listed.map((domain) => domain.discoveryDomainId)).toContain(
        fourth.domain.discoveryDomainId,
      );

      yield* stack.destroy();
      const gone = yield* distilled(
        auth0.getOrganization({ id: organizationId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("OrganizationNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
