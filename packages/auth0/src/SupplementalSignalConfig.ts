import * as signals from "@distilled.cloud/auth0/unstable/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

export interface SupplementalSignalConfigProps {
  /**
   * Whether Auth0 reads the bot and threat signals Akamai adds as headers
   * (when Akamai fronts the tenant's custom domain) and uses them in its
   * risk decisions.
   */
  akamaiEnabled: boolean;
}

export interface SupplementalSignalConfigAttributes {
  /** Whether Auth0 uses Akamai's signals. */
  akamaiEnabled: boolean;
  /**
   * The value of each managed setting before this stack first set it,
   * keyed by Management API field name. `delete` writes it back.
   */
  captured: Record<string, unknown>;
}

export type SupplementalSignalConfig = Resource<
  "Auth0.SupplementalSignalConfig",
  SupplementalSignalConfigProps,
  SupplementalSignalConfigAttributes,
  never,
  Providers
>;

/**
 * Whether Auth0 consumes supplemental bot and threat signals from Akamai
 * in its risk decisions (Early Access). Akamai must sit in front of the
 * tenant's custom domain and forward its signal headers; turning this on
 * without Akamai changes nothing.
 *
 * The setting always exists, so the resource never creates or deletes
 * it: the first deploy records its current value, and destroying the
 * stack writes it back. `alchemy nuke` never resets it.
 *
 * @see https://auth0.com/docs/secure/attack-protection
 *
 * ### Using Akamai signals
 * **Example:** Turn Akamai signals on
 * ```typescript
 * yield* Auth0.SupplementalSignalConfig("Signals", { akamaiEnabled: true });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const SupplementalSignalConfig = Resource<SupplementalSignalConfig>(
  "Auth0.SupplementalSignalConfig",
);

const observe = signals
  .getSupplementalSignals({})
  .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  signals
    .updateSupplementalSignals(body as unknown as signals.UpdateSupplementalSignalsRequest)
    .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

const wireOf = (props: SupplementalSignalConfigProps | undefined): Record<string, unknown> =>
  props === undefined ? {} : { akamai_enabled: props.akamaiEnabled };

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): SupplementalSignalConfigAttributes => ({
  akamaiEnabled: observed.akamai_enabled === true,
  captured,
});

export const SupplementalSignalConfigProvider = () =>
  Provider.succeed(SupplementalSignalConfig, {
    // The setting always exists: nuke never resets it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const observed = yield* observe;
      // A singleton always exists and has no owner to check.
      return toAttrs(
        observed,
        output?.captured ?? planSync(wireOf(olds), observed, undefined).captured,
      );
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe;
      const plan = planSync(wireOf(news), observed, output?.captured);
      const current = plan.body === undefined ? observed : yield* write(plan.body);
      return toAttrs(current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = planRestore(yield* observe, output.captured);
      if (body !== undefined) yield* write(body);
    }),
  });
