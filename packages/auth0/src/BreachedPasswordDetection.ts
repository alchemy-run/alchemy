import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync, propsOf, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * The tenant's breached password detection settings a stack manages. Only
 * the settings given are managed.
 */
export interface BreachedPasswordDetectionProps {
  /** Whether breached password detection is on. */
  enabled?: boolean;
  /**
   * What Auth0 does when a user logs in with a breached password: `block`
   * the login, email the user (`user_notification`), and/or email the
   * tenant's administrators (`admin_notification`).
   */
  shields?: ("block" | "user_notification" | "admin_notification")[];
  /**
   * How often administrators get the `admin_notification` emails:
   * `immediately`, `daily`, `weekly` and/or `monthly`.
   */
  adminNotificationFrequency?: ("immediately" | "daily" | "weekly" | "monthly")[];
  /**
   * Which breach database Auth0 checks: `standard`, or `enhanced`
   * (Credential Guard, an add-on).
   */
  method?: "standard" | "enhanced";
  /**
   * What Auth0 does when a breached password is used to sign up
   * (`pre_user_registration`) or to reset a password
   * (`pre_change_password`): `shields` of `block` and/or
   * `admin_notification`. A stage left out keeps its settings.
   */
  stage?: auth0.BreachedPasswordDetectionStage;
}

export interface BreachedPasswordDetectionAttributes {
  /** Whether breached password detection is on. */
  enabled: boolean | undefined;
  /** What Auth0 does on a login with a breached password. */
  shields: string[] | undefined;
  /** How often administrators are notified. */
  adminNotificationFrequency: string[] | undefined;
  /** Which breach database Auth0 checks. */
  method: string | undefined;
  /** What Auth0 does at sign-up and password reset. */
  stage: auth0.BreachedPasswordDetectionStage | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name (one entry per stage for `stage`).
   * `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type BreachedPasswordDetection = Resource<
  "Auth0.BreachedPasswordDetection",
  BreachedPasswordDetectionProps,
  BreachedPasswordDetectionAttributes,
  never,
  Providers
>;

/**
 * The tenant's breached password detection: Auth0 checks passwords against
 * known data breaches when users log in, sign up or reset their password.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props (and, in `stage`,
 * only the stages given): on the first deploy it records each one's
 * current value, and destroying the stack writes those values back. A
 * setting removed from the props is written back on the next deploy.
 * `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/attack-protection/breached-password-detection
 *
 * ### Configuring breached password detection
 * **Example:** Block breached passwords at login and sign-up
 * ```typescript
 * yield* Auth0.BreachedPasswordDetection("Breached", {
 *   enabled: true,
 *   shields: ["block", "user_notification"],
 *   stage: { pre_user_registration: { shields: ["block"] } },
 * });
 * ```
 *
 * **Example:** Daily administrator digest
 * ```typescript
 * yield* Auth0.BreachedPasswordDetection("Breached", {
 *   enabled: true,
 *   shields: ["admin_notification"],
 *   adminNotificationFrequency: ["daily"],
 * });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const BreachedPasswordDetection = Resource<BreachedPasswordDetection>(
  "Auth0.BreachedPasswordDetection",
);

const FIELDS = {
  enabled: "enabled",
  shields: "shields",
  adminNotificationFrequency: "admin_notification_frequency",
  method: "method",
  stage: "stage",
} as const satisfies Record<keyof BreachedPasswordDetectionProps, string>;

const observe = auth0
  .getBreachedPasswordDetection({})
  .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  auth0
    .patchBreachedPasswordDetection(body as auth0.PatchBreachedPasswordDetectionRequest)
    .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): BreachedPasswordDetectionAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as BreachedPasswordDetectionAttributes;

export const BreachedPasswordDetectionProvider = () =>
  Provider.succeed(BreachedPasswordDetection, {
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
      const plan = planSync(wireOf(FIELDS, news), observed, output?.captured);
      const current = plan.body === undefined ? observed : yield* write(plan.body);
      return toAttrs(current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = planRestore(yield* observe, output.captured);
      if (body !== undefined) yield* write(body);
    }),
  });
