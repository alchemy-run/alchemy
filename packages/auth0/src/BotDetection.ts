import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync, propsOf, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/** How often a flow shows a CAPTCHA. */
export type BotDetectionChallengePolicy = "never" | "when_risky" | "always";

/**
 * The tenant's bot detection settings a stack manages. Only the settings
 * given are managed.
 */
export interface BotDetectionProps {
  /** How sensitive bot detection is: `low`, `medium` or `high`. */
  level?: "low" | "medium" | "high";
  /** When the password login flow shows a CAPTCHA. */
  challengePasswordPolicy?: BotDetectionChallengePolicy;
  /** When the passwordless login flow shows a CAPTCHA. */
  challengePasswordlessPolicy?: BotDetectionChallengePolicy;
  /** When the password reset flow shows a CAPTCHA. */
  challengePasswordResetPolicy?: BotDetectionChallengePolicy;
  /** IP addresses or CIDR ranges that are never challenged. */
  allowlist?: string[];
  /**
   * Whether bot detection only logs what it would have challenged
   * (monitoring mode), without showing a CAPTCHA.
   */
  monitoringModeEnabled?: boolean;
}

export interface BotDetectionAttributes {
  /** How sensitive bot detection is. */
  level: string | undefined;
  /** When the password login flow shows a CAPTCHA. */
  challengePasswordPolicy: string | undefined;
  /** When the passwordless login flow shows a CAPTCHA. */
  challengePasswordlessPolicy: string | undefined;
  /** When the password reset flow shows a CAPTCHA. */
  challengePasswordResetPolicy: string | undefined;
  /** IP addresses or CIDR ranges that are never challenged. */
  allowlist: string[] | undefined;
  /** Whether bot detection runs in monitoring mode. */
  monitoringModeEnabled: boolean | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name. `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type BotDetection = Resource<
  "Auth0.BotDetection",
  BotDetectionProps,
  BotDetectionAttributes,
  never,
  Providers
>;

/**
 * The tenant's bot detection: Auth0 scores each login, passwordless and
 * password reset attempt and shows a CAPTCHA (see {@link Captcha}) to the
 * ones that look automated.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. A setting removed from the props is written
 * back on the next deploy. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/attack-protection/bot-detection
 *
 * ### Configuring bot detection
 * **Example:** Challenge risky password logins
 * ```typescript
 * yield* Auth0.BotDetection("Bots", {
 *   level: "high",
 *   challengePasswordPolicy: "when_risky",
 *   challengePasswordResetPolicy: "when_risky",
 * });
 * ```
 *
 * **Example:** Monitor before enforcing
 * ```typescript
 * yield* Auth0.BotDetection("Bots", {
 *   monitoringModeEnabled: true,
 *   allowlist: ["203.0.113.0/24"],
 * });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const BotDetection = Resource<BotDetection>("Auth0.BotDetection");

const FIELDS = {
  level: "bot_detection_level",
  challengePasswordPolicy: "challenge_password_policy",
  challengePasswordlessPolicy: "challenge_passwordless_policy",
  challengePasswordResetPolicy: "challenge_password_reset_policy",
  allowlist: "allowlist",
  monitoringModeEnabled: "monitoring_mode_enabled",
} as const satisfies Record<keyof BotDetectionProps, string>;

const observe = auth0
  .getBotDetection({})
  .pipe(Effect.map((settings) => settings as unknown as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  auth0
    .patchBotDetection(body as auth0.PatchBotDetectionRequest)
    .pipe(Effect.map((settings) => settings as unknown as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): BotDetectionAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as BotDetectionAttributes;

export const BotDetectionProvider = () =>
  Provider.succeed(BotDetection, {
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
