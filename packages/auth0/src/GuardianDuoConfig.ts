import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "./Providers.ts";

export interface GuardianDuoConfigProps {
  /** The integration key of the Duo Auth API application. */
  ikey: string;
  /** The secret key of the Duo Auth API application. */
  skey: string | Redacted.Redacted<string>;
  /** The API hostname of the Duo account, e.g. `api-1a2b3c4d.duosecurity.com`. */
  host: string;
}

export interface GuardianDuoConfigAttributes {
  /** The integration key. */
  ikey: string | undefined;
  /** The API hostname. */
  host: string | undefined;
  /**
   * The Duo settings the tenant had before this stack first set them
   * (`null` for a setting it didn't have), the secret key as a redacted
   * value. `delete` writes these back.
   */
  captured: {
    ikey: string | null;
    skey: Redacted.Redacted<string> | null;
    host: string | null;
  };
}

export type GuardianDuoConfig = Resource<
  "Auth0.GuardianDuoConfig",
  GuardianDuoConfigProps,
  GuardianDuoConfigAttributes,
  never,
  Providers
>;

/**
 * The tenant's Duo Security settings for the `duo` MFA factor: the keys
 * and API hostname of a Duo Auth API application. Enable the factor with
 * {@link GuardianFactor}.
 *
 * The settings always exist (empty until set), so the resource never
 * creates or deletes them. On the first deploy it records the current
 * settings, secret key included (Auth0 returns it; it is kept redacted),
 * and destroying the stack writes them back, clearing them when there
 * were none. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors/configure-cisco-duo-for-mfa
 *
 * ### Configuring Duo
 * **Example:** Duo keys from config
 * ```typescript
 * yield* Auth0.GuardianDuoConfig("Duo", {
 *   ikey: "DIWJ8X6AEYOR5OMC6TQ1",
 *   skey: yield* Config.Redacted("DUO_SECRET_KEY"),
 *   host: "api-1a2b3c4d.duosecurity.com",
 * });
 * yield* Auth0.GuardianFactor("Duo", { name: "duo", enabled: true });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianDuoConfig = Resource<GuardianDuoConfig>("Auth0.GuardianDuoConfig");

type Settings = GuardianDuoConfigAttributes["captured"];

const plain = (value: string | Redacted.Redacted<string> | null | undefined) =>
  value === null || value === undefined
    ? undefined
    : Redacted.isRedacted(value)
      ? Redacted.value(value)
      : value;

/** The settings as `GET` returns them; a missing setting is `null`. */
const observe = auth0.getFactorDuoSettings({}).pipe(
  Effect.map((settings): Settings => ({
    ikey: settings.ikey || null,
    skey:
      settings.skey === undefined || plain(settings.skey) === ""
        ? null
        : Redacted.isRedacted(settings.skey)
          ? settings.skey
          : Redacted.make(settings.skey),
    host: settings.host || null,
  })),
);

const toAttrs = (observed: Settings, captured: Settings): GuardianDuoConfigAttributes => ({
  ikey: observed.ikey ?? undefined,
  host: observed.host ?? undefined,
  captured,
});

export const GuardianDuoConfigProvider = () =>
  Provider.succeed(GuardianDuoConfig, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const observed = yield* observe;
      // A singleton always exists and has no owner to check. Without state,
      // what the tenant holds now is the capture.
      return toAttrs(observed, output?.captured ?? observed);
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe;
      const captured = output?.captured ?? observed;
      // Guardian reads can lag a write by seconds, so a stale read must
      // never skip the write: reconcile runs only when the props changed.
      const written = yield* auth0.patchFactorDuoSettings({
        ikey: news.ikey,
        skey: Redacted.isRedacted(news.skey) ? news.skey : Redacted.make(news.skey),
        host: news.host,
      });
      return toAttrs(
        { ...observed, ikey: written.ikey ?? null, host: written.host ?? null },
        captured,
      );
    }),

    delete: Effect.fn(function* ({ output }) {
      const captured = output.captured;
      // `PUT` replaces the settings whole: `{}` clears them. Written whatever
      // a (possibly stale) read shows.
      const body: auth0.PutFactorDuoSettingsRequest = {};
      if (captured.ikey !== null) body.ikey = captured.ikey;
      if (captured.skey !== null) body.skey = captured.skey;
      if (captured.host !== null) body.host = captured.host;
      yield* auth0.putFactorDuoSettings(body);
    }),
  });
