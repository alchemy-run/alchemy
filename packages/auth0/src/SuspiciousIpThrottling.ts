import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync, propsOf, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * The tenant's suspicious IP throttling settings a stack manages. Only the
 * settings given are managed.
 */
export interface SuspiciousIpThrottlingProps {
  /** Whether suspicious IP throttling is on. */
  enabled?: boolean;
  /**
   * What Auth0 does when an IP address exceeds a stage's limit: `block`
   * further attempts from it, and/or email the tenant's administrators
   * (`admin_notification`).
   */
  shields?: ("block" | "admin_notification")[];
  /** IP addresses or CIDR ranges that are never throttled. */
  allowlist?: string[];
  /**
   * Limits per stage: `pre_login` (login attempts per day),
   * `pre_user_registration` and `pre_custom_token_exchange`, each with
   * `max_attempts` and `rate` (milliseconds between granted attempts). A
   * stage left out keeps its limits.
   */
  stage?: auth0.SuspiciousIPThrottlingStage;
}

export interface SuspiciousIpThrottlingAttributes {
  /** Whether suspicious IP throttling is on. */
  enabled: boolean | undefined;
  /** What Auth0 does when a limit is exceeded. */
  shields: string[] | undefined;
  /** IP addresses or CIDR ranges that are never throttled. */
  allowlist: string[] | undefined;
  /** Limits per stage. */
  stage: auth0.SuspiciousIPThrottlingStage | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name (one entry per stage for `stage`).
   * `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type SuspiciousIpThrottling = Resource<
  "Auth0.SuspiciousIpThrottling",
  SuspiciousIpThrottlingProps,
  SuspiciousIpThrottlingAttributes,
  never,
  Providers
>;

/**
 * The tenant's suspicious IP throttling: Auth0 throttles an IP address
 * that makes too many login or sign-up attempts across many accounts.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props (and, in `stage`,
 * only the stages given): on the first deploy it records each one's
 * current value, and destroying the stack writes those values back. A
 * setting removed from the props is written back on the next deploy.
 * `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/attack-protection/suspicious-ip-throttling
 *
 * ### Configuring suspicious IP throttling
 * **Example:** Block and notify administrators
 * ```typescript
 * yield* Auth0.SuspiciousIpThrottling("Throttling", {
 *   enabled: true,
 *   shields: ["block", "admin_notification"],
 * });
 * ```
 *
 * **Example:** Tighter login limits and a trusted network
 * ```typescript
 * yield* Auth0.SuspiciousIpThrottling("Throttling", {
 *   allowlist: ["203.0.113.0/24"],
 *   stage: { pre_login: { max_attempts: 50, rate: 1_728_000 } },
 * });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const SuspiciousIpThrottling = Resource<SuspiciousIpThrottling>(
  "Auth0.SuspiciousIpThrottling",
);

const FIELDS = {
  enabled: "enabled",
  shields: "shields",
  allowlist: "allowlist",
  stage: "stage",
} as const satisfies Record<keyof SuspiciousIpThrottlingProps, string>;

const observe = auth0
  .getSuspiciousIpThrottling({})
  .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  auth0
    .patchSuspiciousIpThrottling(body as auth0.PatchSuspiciousIpThrottlingRequest)
    .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): SuspiciousIpThrottlingAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as SuspiciousIpThrottlingAttributes;

export const SuspiciousIpThrottlingProvider = () =>
  Provider.succeed(SuspiciousIpThrottling, {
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
