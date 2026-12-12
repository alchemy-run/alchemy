import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync, propsOf, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * The tenant's brute-force protection settings a stack manages. Only the
 * settings given are managed.
 */
export interface BruteForceProtectionProps {
  /** Whether brute-force protection is on. */
  enabled?: boolean;
  /**
   * What Auth0 does when an account reaches `maxAttempts` failed logins:
   * `block` the account for the IP address, and/or email the user
   * (`user_notification`).
   */
  shields?: ("block" | "user_notification")[];
  /** IP addresses or CIDR ranges brute-force protection never blocks. */
  allowlist?: string[];
  /**
   * Whether failed attempts are counted per account and IP address
   * (`count_per_identifier_and_ip`) or per account from any IP address
   * (`count_per_identifier`).
   */
  mode?: "count_per_identifier_and_ip" | "count_per_identifier";
  /**
   * Whether the unblock link in the user's email submits the unblock form
   * on its own (`auto`) or asks the user to submit it (`manual`).
   */
  formSubmissionMode?: "auto" | "manual";
  /** Failed logins allowed before the account is blocked (1 to 100). */
  maxAttempts?: number;
}

export interface BruteForceProtectionAttributes {
  /** Whether brute-force protection is on. */
  enabled: boolean | undefined;
  /** What Auth0 does when the threshold is reached. */
  shields: string[] | undefined;
  /** IP addresses or CIDR ranges that are never blocked. */
  allowlist: string[] | undefined;
  /** How failed attempts are counted. */
  mode: string | undefined;
  /** How the unblock form is submitted. */
  formSubmissionMode: string | undefined;
  /** Failed logins allowed before the account is blocked. */
  maxAttempts: number | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name. `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type BruteForceProtection = Resource<
  "Auth0.BruteForceProtection",
  BruteForceProtectionProps,
  BruteForceProtectionAttributes,
  never,
  Providers
>;

/**
 * The tenant's brute-force protection: how many failed logins an account
 * may have from one IP address before Auth0 blocks it, and whether Auth0
 * emails the user.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. A setting removed from the props is written
 * back on the next deploy. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/attack-protection/brute-force-protection
 *
 * ### Configuring brute-force protection
 * **Example:** Block after 5 failed logins and notify the user
 * ```typescript
 * yield* Auth0.BruteForceProtection("BruteForce", {
 *   enabled: true,
 *   shields: ["block", "user_notification"],
 *   maxAttempts: 5,
 * });
 * ```
 *
 * **Example:** Never block the office network
 * ```typescript
 * yield* Auth0.BruteForceProtection("BruteForce", {
 *   allowlist: ["203.0.113.0/24"],
 *   mode: "count_per_identifier_and_ip",
 * });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const BruteForceProtection = Resource<BruteForceProtection>("Auth0.BruteForceProtection");

const FIELDS = {
  enabled: "enabled",
  shields: "shields",
  allowlist: "allowlist",
  mode: "mode",
  formSubmissionMode: "form_submission_mode",
  maxAttempts: "max_attempts",
} as const satisfies Record<keyof BruteForceProtectionProps, string>;

const observe = auth0
  .getBruteForceProtection({})
  .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  auth0
    .patchBruteForceProtection(body as auth0.PatchBruteForceProtectionRequest)
    .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): BruteForceProtectionAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as BruteForceProtectionAttributes;

export const BruteForceProtectionProvider = () =>
  Provider.succeed(BruteForceProtection, {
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
