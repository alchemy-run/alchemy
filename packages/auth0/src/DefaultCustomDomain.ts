import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

export interface DefaultCustomDomainProps {
  /**
   * The domain Auth0 uses by default in emails, links and the endpoints it
   * advertises: a verified {@link CustomDomain}'s `domain`, or the tenant's
   * canonical domain (`<tenant>.<region>.auth0.com`).
   */
  domain: string;
}

export interface DefaultCustomDomainAttributes {
  /** The default domain. */
  domain: string;
  /**
   * The default domain before the stack first set it. `delete` sets it
   * back.
   */
  captured: string;
}

export type DefaultCustomDomain = Resource<
  "Auth0.DefaultCustomDomain",
  DefaultCustomDomainProps,
  DefaultCustomDomainAttributes,
  never,
  Providers
>;

/**
 * The domain Auth0 uses by default when a tenant has custom domains: in
 * emails (verification, password reset, invitations), in links it
 * generates, and as the issuer it advertises when a request names no
 * domain.
 *
 * Every tenant has a default domain (its canonical `*.auth0.com` domain
 * until a custom domain is made the default), so the resource never
 * creates or deletes it. The first deploy records the current default, and
 * destroying the stack sets it back. Only a verified custom domain or the
 * canonical domain can be the default. Changing it needs a verified credit
 * card on the Auth0 account, like custom domains themselves.
 *
 * @see https://auth0.com/docs/customize/custom-domains/multiple-custom-domains
 *
 * ### Making a custom domain the default
 * **Example:** Default to a verified custom domain
 * ```typescript
 * const login = yield* Auth0.CustomDomain("Login", {
 *   domain: "login.example.com",
 *   waitForVerification: true,
 * });
 * yield* Auth0.DefaultCustomDomain("Default", { domain: login.domain });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const DefaultCustomDomain = Resource<DefaultCustomDomain>("Auth0.DefaultCustomDomain");

/** The tenant's default domain. */
const observe = auth0.getDefault({}).pipe(Effect.map((current) => current.domain));

const setDefault = (domain: string) => auth0.patchDefault({ domain });

export const DefaultCustomDomainProvider = () =>
  Provider.succeed(DefaultCustomDomain, {
    // The tenant always has a default domain: nuke never resets it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // The domain updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const domain = yield* observe;
      // A singleton always exists and has no owner to check.
      return { domain, captured: output?.captured ?? domain };
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Observe, and capture the default the first time the stack sets it.
      const observed = yield* observe;
      const captured = output?.captured ?? observed;
      // Sync: Auth0 stores domains lowercase.
      if (observed.toLowerCase() !== news.domain.toLowerCase()) yield* setDefault(news.domain);
      return { domain: news.domain, captured };
    }),

    delete: Effect.fn(function* ({ output }) {
      // Set back the default captured before the stack set it.
      const observed = yield* observe;
      if (observed.toLowerCase() !== output.captured.toLowerCase()) {
        yield* setDefault(output.captured);
      }
    }),
  });
