import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planSync, planWrite, restoreAll, wireOf } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * When Auth0 asks for a second factor: on every login to every application
 * (`all-applications`), or when Adaptive MFA judges the login risky
 * (`confidence-score`).
 */
export type GuardianPolicyName = "all-applications" | "confidence-score";

export interface GuardianPolicyProps {
  /**
   * When Auth0 requires multi-factor authentication. `[]` never requires it
   * (Actions can still challenge a user); `["all-applications"]` requires
   * it on every login; `["confidence-score"]` requires it when Adaptive MFA
   * scores the login as risky (an Enterprise feature).
   */
  policies: GuardianPolicyName[];
}

export interface GuardianPolicyAttributes {
  /** When Auth0 requires multi-factor authentication. */
  policies: string[];
  /**
   * The policies the tenant had before this stack first set them, under
   * the key `policies`. `delete` writes them back.
   */
  captured: Record<string, unknown>;
}

export type GuardianPolicy = Resource<
  "Auth0.GuardianPolicy",
  GuardianPolicyProps,
  GuardianPolicyAttributes,
  never,
  Providers
>;

/**
 * The tenant's multi-factor authentication policy: whether Auth0 asks
 * every user for a second factor, only risky logins, or none.
 *
 * Enable the factors users can use with {@link GuardianFactor}. The policy
 * applies to interactive logins; client-credentials tokens (machine to
 * machine) never use MFA.
 *
 * The policy always exists, so the resource never creates or deletes it.
 * On the first deploy it records the current policy, and destroying the
 * stack writes it back. `alchemy nuke` never resets it.
 *
 * Auth0 turns the tenant's risk assessment on when the policy becomes
 * `["confidence-score"]`, and leaves it on when the policy changes back or
 * the stack is destroyed.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/enable-mfa
 *
 * ### Requiring MFA
 * **Example:** Require a second factor on every login
 * ```typescript
 * yield* Auth0.GuardianFactor("Otp", { name: "otp", enabled: true });
 * yield* Auth0.GuardianPolicy("Mfa", { policies: ["all-applications"] });
 * ```
 *
 * **Example:** Adaptive MFA: only risky logins
 * ```typescript
 * yield* Auth0.GuardianPolicy("Mfa", { policies: ["confidence-score"] });
 * ```
 *
 * **Example:** Never require MFA (leave it to Actions)
 * ```typescript
 * yield* Auth0.GuardianPolicy("Mfa", { policies: [] });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianPolicy = Resource<GuardianPolicy>("Auth0.GuardianPolicy");

const FIELDS = {
  policies: "policies",
} as const satisfies Record<keyof GuardianPolicyProps, string>;

const observe = auth0
  .getPolicies({})
  .pipe(Effect.map((policies): Record<string, unknown> => ({ policies })));

const write = (body: Record<string, unknown>) =>
  auth0
    .putPolicies({ body: body.policies as GuardianPolicyName[] })
    .pipe(Effect.map((policies): Record<string, unknown> => ({ policies })));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): GuardianPolicyAttributes => ({
  policies: [...((observed.policies as string[] | undefined) ?? [])],
  captured,
});

export const GuardianPolicyProvider = () =>
  Provider.succeed(GuardianPolicy, {
    // The policy always exists: nuke never resets it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // The policy updates in place.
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
      const current = plan.body === undefined ? observed : yield* write(plan.body);
      return toAttrs(current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = restoreAll(output.captured);
      if (body !== undefined) yield* write(body);
    }),
  });
