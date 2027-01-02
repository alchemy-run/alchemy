import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planSync, planWrite, restoreAll, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/** A multi-factor authentication factor. */
export type GuardianFactorName =
  | "sms"
  | "push-notification"
  | "email"
  | "duo"
  | "otp"
  | "webauthn-roaming"
  | "webauthn-platform"
  | "recovery-code"
  | "passkey";

export interface GuardianFactorProps {
  /**
   * The factor: `otp` (authenticator apps), `email`, `sms` (needs a phone
   * provider and {@link GuardianPhoneConfig}), `push-notification` (Auth0
   * Guardian app or your own, see {@link GuardianPushConfig}), `duo` (see
   * {@link GuardianDuoConfig}), `webauthn-roaming` (security keys),
   * `webauthn-platform` (device biometrics), `recovery-code`, or `passkey`
   * (needs Auth0 Support to enable it for the tenant).
   *
   * Changing it replaces the resource: the old factor's setting is written
   * back and the new one is set.
   */
  name: GuardianFactorName;
  /** Whether users can enroll in and use the factor. */
  enabled: boolean;
}

export interface GuardianFactorAttributes {
  /** The factor. */
  name: GuardianFactorName;
  /** Whether the factor is enabled. */
  enabled: boolean;
  /** Whether the factor's trial has expired (a plan-gated factor on a lapsed trial). */
  trialExpired: boolean | undefined;
  /**
   * Whether the factor was enabled before this stack first set it, under
   * the key `enabled`. `delete` writes it back.
   */
  captured: Record<string, unknown>;
}

export type GuardianFactor = Resource<
  "Auth0.GuardianFactor",
  GuardianFactorProps,
  GuardianFactorAttributes,
  never,
  Providers
>;

/**
 * Enables or disables one multi-factor authentication factor on the tenant.
 * Declare one resource per factor a stack manages.
 *
 * Enabling a factor lets users enroll in it; {@link GuardianPolicy} decides
 * when Auth0 asks for it.
 *
 * Factors always exist, so the resource never creates or deletes them. On
 * the first deploy it records whether the factor was enabled, and
 * destroying the stack writes that back. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors
 *
 * ### Enabling factors
 * **Example:** Authenticator apps and recovery codes
 * ```typescript
 * yield* Auth0.GuardianFactor("Otp", { name: "otp", enabled: true });
 * yield* Auth0.GuardianFactor("RecoveryCode", { name: "recovery-code", enabled: true });
 * ```
 *
 * **Example:** Security keys and device biometrics
 * ```typescript
 * yield* Auth0.GuardianFactor("SecurityKeys", { name: "webauthn-roaming", enabled: true });
 * yield* Auth0.GuardianFactor("Biometrics", { name: "webauthn-platform", enabled: true });
 * ```
 *
 * ### Disabling a factor
 * **Example:** Turn off email codes
 * ```typescript
 * yield* Auth0.GuardianFactor("Email", { name: "email", enabled: false });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianFactor = Resource<GuardianFactor>("Auth0.GuardianFactor");

const FIELDS = {
  enabled: "enabled",
} as const satisfies Record<Exclude<keyof GuardianFactorProps, "name">, string>;

/**
 * The factor as `GET /guardian/factors` lists it. A factor the tenant is
 * not entitled to (`passkey` without Support enabling it) is not listed.
 */
const observe = (name: GuardianFactorName) =>
  auth0.getFactors({}).pipe(
    Effect.map((factors): Record<string, unknown> => {
      const factor = factors.find((f) => f.name === name);
      return factor === undefined
        ? {}
        : { enabled: factor.enabled, trial_expired: factor.trial_expired };
    }),
  );

/** Sets the factor; the answer holds only `enabled`, the rest is kept from `observed`. */
const write = (
  name: GuardianFactorName,
  observed: Record<string, unknown>,
  body: Record<string, unknown>,
) =>
  auth0
    .putFactorsByName({ name, enabled: body.enabled as boolean })
    .pipe(
      Effect.map((factor): Record<string, unknown> => ({ ...observed, enabled: factor.enabled })),
    );

const toAttrs = (
  name: GuardianFactorName,
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): GuardianFactorAttributes => ({
  name,
  enabled: observed.enabled === true,
  trialExpired: observed.trial_expired as boolean | undefined,
  captured,
});

export const GuardianFactorProvider = () =>
  Provider.succeed(GuardianFactor, {
    // Factors always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      // Each resource manages one factor: another factor is another resource.
      if (olds !== undefined && olds.name !== news.name) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const name = output?.name ?? olds?.name;
      if (name === undefined) return undefined;
      const observed = yield* observe(name);
      // A singleton always exists and has no owner to check.
      return toAttrs(
        name,
        observed,
        output?.captured ?? planSync(wireOf(FIELDS, olds), observed, undefined).captured,
      );
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe(news.name);
      // A capture belongs to the factor it was taken from.
      const previous = output?.name === news.name ? output.captured : undefined;
      // Guardian reads can lag a write by seconds: always write.
      const plan = planWrite(wireOf(FIELDS, news), observed, previous);
      const current =
        plan.body === undefined ? observed : yield* write(news.name, observed, plan.body);
      return toAttrs(news.name, current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = restoreAll(output.captured);
      if (body !== undefined) yield* write(output.name, {}, body);
    }),
  });
