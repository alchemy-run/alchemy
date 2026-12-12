import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync, propsOf, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/** The tenant's phone provider protection setting a stack manages. */
export interface PhoneProviderProtectionProps {
  /**
   * How Auth0 backs off repeated SMS and voice messages to one number, to
   * limit toll fraud: `default`, or `exponential` (each further message to
   * the number waits longer).
   */
  type?: "default" | "exponential";
}

export interface PhoneProviderProtectionAttributes {
  /** The backoff strategy for repeated messages to one number. */
  type: string | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name. `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type PhoneProviderProtection = Resource<
  "Auth0.PhoneProviderProtection",
  PhoneProviderProtectionProps,
  PhoneProviderProtectionAttributes,
  never,
  Providers
>;

/**
 * The tenant's phone provider protection: how Auth0 backs off repeated
 * SMS and voice messages (MFA, passwordless) to one phone number, to limit
 * toll fraud.
 *
 * The setting always exists, so the resource never creates or deletes it.
 * On the first deploy it records the current value, and destroying the
 * stack writes it back. `alchemy nuke` never resets it.
 *
 * @see https://auth0.com/docs/secure/attack-protection
 *
 * ### Configuring phone provider protection
 * **Example:** Exponential backoff
 * ```typescript
 * yield* Auth0.PhoneProviderProtection("TollFraud", {
 *   type: "exponential",
 * });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const PhoneProviderProtection = Resource<PhoneProviderProtection>(
  "Auth0.PhoneProviderProtection",
);

const FIELDS = {
  type: "type",
} as const satisfies Record<keyof PhoneProviderProtectionProps, string>;

const observe = auth0
  .getPhoneProviderProtection({})
  .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  auth0
    .patchPhoneProviderProtection(
      // The sync sends only the fields to change, and `type` is the only one.
      body as unknown as auth0.PatchPhoneProviderProtectionRequest,
    )
    .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): PhoneProviderProtectionAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as PhoneProviderProtectionAttributes;

export const PhoneProviderProtectionProvider = () =>
  Provider.succeed(PhoneProviderProtection, {
    // The setting always exists: nuke never resets it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // The setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const observed = yield* observe;
      // A singleton always exists and has no owner to check.
      return toAttrs(
        observed,
        output?.captured ?? planSync(wireOf(FIELDS, olds), observed, undefined).captured,
      );
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe;
      const plan = planSync(wireOf(FIELDS, news), observed, output?.captured);
      const current = plan.body === undefined ? observed : yield* write(plan.body);
      return toAttrs(current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = planRestore(yield* observe, output.captured);
      if (body !== undefined) yield* write(body);
    }),
  });
