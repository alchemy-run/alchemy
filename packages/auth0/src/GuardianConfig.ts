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
 * The tenant's MFA session settings a stack manages. Only the settings
 * given are managed.
 */
export interface GuardianConfigProps {
  /**
   * Whether the MFA prompt in Universal Login shows a "Remember this
   * device" checkbox, so a user can skip MFA on that browser for a while.
   */
  displayRememberMeCheckbox?: boolean;
  /** Whether the "Remember this device" checkbox starts checked. */
  rememberMeDefaultValue?: boolean;
  /**
   * Seconds of inactivity after which a remembered browser must pass MFA
   * again: 1 hour (3600) to 30 days (2592000), and no more than
   * `mfaSessionOverallTimeout`.
   */
  mfaSessionInactivityTimeout?: number;
  /**
   * Seconds after which a remembered browser must pass MFA again,
   * whatever its activity: 1 hour (3600) to 90 days (7776000).
   */
  mfaSessionOverallTimeout?: number;
}

export interface GuardianConfigAttributes {
  /** Whether the "Remember this device" checkbox is shown. */
  displayRememberMeCheckbox: boolean | undefined;
  /** Whether the checkbox starts checked. */
  rememberMeDefaultValue: boolean | undefined;
  /** Seconds of inactivity before MFA is asked again. */
  mfaSessionInactivityTimeout: number | undefined;
  /** Seconds before MFA is asked again regardless of activity. */
  mfaSessionOverallTimeout: number | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name. `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type GuardianConfig = Resource<
  "Auth0.GuardianConfig",
  GuardianConfigProps,
  GuardianConfigAttributes,
  never,
  Providers
>;

/**
 * The tenant's MFA session settings: whether users can have a browser
 * remembered so it skips MFA, and how long that lasts.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. A setting removed from the props is written
 * back on the next deploy. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/customize-mfa
 *
 * ### Remembering browsers
 * **Example:** Offer "Remember this device" for a week
 * ```typescript
 * yield* Auth0.GuardianConfig("MfaSessions", {
 *   displayRememberMeCheckbox: true,
 *   rememberMeDefaultValue: false,
 *   mfaSessionInactivityTimeout: 7 * 24 * 3600,
 *   mfaSessionOverallTimeout: 30 * 24 * 3600,
 * });
 * ```
 *
 * **Example:** Ask for MFA on every login
 * ```typescript
 * yield* Auth0.GuardianConfig("MfaSessions", {
 *   displayRememberMeCheckbox: false,
 * });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianConfig = Resource<GuardianConfig>("Auth0.GuardianConfig");

const FIELDS = {
  displayRememberMeCheckbox: "display_remember_me_checkbox",
  rememberMeDefaultValue: "remember_me_default_value",
  mfaSessionInactivityTimeout: "mfa_session_inactivity_timeout",
  mfaSessionOverallTimeout: "mfa_session_overall_timeout",
} as const satisfies Record<keyof GuardianConfigProps, string>;

const observe = auth0
  .getGuardianSettings({})
  .pipe(Effect.map((settings) => settings as unknown as Record<string, unknown>));

/** `PUT /guardian/settings` requires every field: the observed ones fill the rest. */
const write = (observed: Record<string, unknown>, body: Record<string, unknown>) =>
  auth0
    .setGuardianSettings(
      putBody(FIELDS, observed, body) as unknown as auth0.SetGuardianSettingsRequest,
    )
    .pipe(Effect.map((settings) => settings as unknown as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): GuardianConfigAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as GuardianConfigAttributes;

export const GuardianConfigProvider = () =>
  Provider.succeed(GuardianConfig, {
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
