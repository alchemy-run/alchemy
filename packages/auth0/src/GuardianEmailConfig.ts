import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  planSync,
  planWrite,
  propsOf,
  putBody,
  restoreAll,
  withLastWritten,
  wireOf,
} from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * The email MFA factor's code settings a stack manages. Only the settings
 * given are managed.
 */
export interface GuardianEmailConfigProps {
  /** Digits in the one-time code Auth0 emails (4 to 10). @default 6 */
  otpLength?: number;
  /** Seconds the code stays valid (30 to 3600). @default 300 */
  otpExpirationTime?: number;
}

export interface GuardianEmailConfigAttributes {
  /** Digits in the emailed code. */
  otpLength: number | undefined;
  /** Seconds the code stays valid. */
  otpExpirationTime: number | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name. `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type GuardianEmailConfig = Resource<
  "Auth0.GuardianEmailConfig",
  GuardianEmailConfigProps,
  GuardianEmailConfigAttributes,
  never,
  Providers
>;

/**
 * The one-time code settings of the `email` MFA factor: how long the code
 * is and how long it stays valid. Enable the factor with
 * {@link GuardianFactor}.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors/configure-email-notifications-for-mfa
 *
 * ### Configuring email codes
 * **Example:** Eight-digit codes valid for ten minutes
 * ```typescript
 * yield* Auth0.GuardianFactor("Email", { name: "email", enabled: true });
 * yield* Auth0.GuardianEmailConfig("EmailCodes", {
 *   otpLength: 8,
 *   otpExpirationTime: 600,
 * });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianEmailConfig = Resource<GuardianEmailConfig>("Auth0.GuardianEmailConfig");

const FIELDS = {
  otpLength: "otp_length",
  otpExpirationTime: "otp_expiration_time",
} as const satisfies Record<keyof GuardianEmailConfigProps, string>;

const observe = auth0
  .getEmailFactorSettings({})
  .pipe(Effect.map((settings) => settings as unknown as Record<string, unknown>));

/** The `PUT` requires both fields: the observed one fills the other. */
const write = (observed: Record<string, unknown>, body: Record<string, unknown>) =>
  auth0
    .setEmailFactorSettings(
      putBody(FIELDS, observed, body) as unknown as auth0.SetEmailFactorSettingsRequest,
    )
    .pipe(Effect.map((settings) => settings as unknown as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): GuardianEmailConfigAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as GuardianEmailConfigAttributes;

export const GuardianEmailConfigProvider = () =>
  Provider.succeed(GuardianEmailConfig, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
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
      const plan = planWrite(wireOf(FIELDS, news), observed, output?.captured);
      const current =
        plan.body === undefined
          ? observed
          : yield* write(withLastWritten(FIELDS, observed, output), plan.body);
      return toAttrs(current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const observed = yield* observe;
      const body = restoreAll(output.captured);
      if (body !== undefined) yield* write(withLastWritten(FIELDS, observed, output), body);
    }),
  });
