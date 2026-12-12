import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { sameValue } from "./internal/Compare.ts";
import type { Providers } from "./Providers.ts";

/** A phone delivery service: Twilio, or a `custom-phone-provider` Action. */
export type PhoneProviderName = auth0.PhoneProviderNameEnum;

/** How a code is delivered: SMS or a voice call. */
export type PhoneDeliveryMethod = "text" | "voice";

export interface PhoneProviderConfiguration {
  /** The delivery methods the provider offers. */
  deliveryMethods: PhoneDeliveryMethod[];
  /** Twilio account SID (`twilio`). */
  sid?: string;
  /** Phone number messages come from (`twilio`). */
  defaultFrom?: string;
  /** Twilio Messaging Service SID, instead of `defaultFrom` (`twilio`). */
  mssid?: string;
}

export interface PhoneProviderProps {
  /**
   * The delivery service. A `custom` provider needs a deployed
   * `custom-phone-provider` {@link Action}. Changing it replaces the
   * resource (the old provider is removed first: a tenant holds one).
   */
  name: PhoneProviderName;
  /**
   * Whether the provider is turned off.
   * @default false
   */
  disabled?: boolean;
  /** The provider's configuration. */
  configuration: PhoneProviderConfiguration;
  /**
   * The Twilio auth token (`twilio`). Auth0 never returns it, so Alchemy
   * detects a change against a hash of what it last sent.
   */
  authToken?: string | Redacted.Redacted<string>;
}

export interface PhoneProviderAttributes {
  /** ID of the provider. */
  providerId: string;
  /** The delivery service. */
  name: string;
  /** The channel the provider serves (`phone`). */
  channel: string | undefined;
  /** Whether the provider is turned off. */
  disabled: boolean | undefined;
  /** The provider's configuration, as Auth0 holds it. */
  configuration: Record<string, unknown> | undefined;
  /**
   * SHA-256 of the auth token Alchemy last sent; the token itself is
   * never stored.
   */
  credentialsHash: string | undefined;
  /**
   * Whether this stack created the provider. A provider it adopted is
   * written back to {@link captured} on delete instead of being deleted.
   */
  created: boolean;
  /** The adopted provider's `disabled` and `configuration` before this stack changed them. */
  captured: Record<string, unknown> | undefined;
}

export type PhoneProvider = Resource<
  "Auth0.PhoneProvider",
  PhoneProviderProps,
  PhoneProviderAttributes,
  never,
  Providers
>;

/**
 * The tenant's phone delivery provider: the service Auth0 sends SMS and
 * voice codes through (MFA, passwordless, phone verification), with its
 * message templates in {@link PhoneTemplate}.
 *
 * A tenant holds at most one provider. When the tenant has none, the
 * stack creates it and destroying the stack deletes it. A provider that
 * already exists is not the stack's: deploying refuses it unless you pass
 * `--adopt`, and an adopted provider is written back to its `disabled`
 * and `configuration` before the stack changed them when the stack is
 * destroyed, never deleted (its auth token can't be: Auth0 never returns
 * it). Changing `name` replaces the provider. `alchemy nuke` never deletes
 * it.
 *
 * @see https://auth0.com/docs/customize/phone-messages/configure-phone-messaging-providers
 *
 * ### Sending through Twilio
 * **Example:** SMS from a Twilio number
 * ```typescript
 * yield* Auth0.PhoneProvider("Phone", {
 *   name: "twilio",
 *   configuration: {
 *     sid: "AC00000000000000000000000000000000",
 *     defaultFrom: "+15555550100",
 *     deliveryMethods: ["text"],
 *   },
 *   authToken: yield* Config.Redacted("TWILIO_AUTH_TOKEN"),
 * });
 * ```
 *
 * **Example:** SMS and voice through a Messaging Service
 * ```typescript
 * yield* Auth0.PhoneProvider("Phone", {
 *   name: "twilio",
 *   configuration: {
 *     sid: "AC00000000000000000000000000000000",
 *     mssid: "MG00000000000000000000000000000000",
 *     deliveryMethods: ["text", "voice"],
 *   },
 *   authToken: yield* Config.Redacted("TWILIO_AUTH_TOKEN"),
 * });
 * ```
 *
 * @resource
 * @product Branding
 */
export const PhoneProvider = Resource<PhoneProvider>("Auth0.PhoneProvider");

type Observed = Record<string, unknown> & { id?: string };

/** Whether two configurations hold the same fields (delivery methods in any order). */
const sameConfiguration = (observed: unknown, desired: unknown) =>
  sameValue(observed, desired) && sameValue(desired, observed);

const plainValue = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** The configuration in Management API shape. */
const toConfiguration = (configuration: PhoneProviderConfiguration): Record<string, unknown> => {
  const body: Record<string, unknown> = { delivery_methods: configuration.deliveryMethods };
  if (configuration.sid !== undefined) body.sid = configuration.sid;
  if (configuration.defaultFrom !== undefined) body.default_from = configuration.defaultFrom;
  if (configuration.mssid !== undefined) body.mssid = configuration.mssid;
  return body;
};

/** The credentials in Management API shape, secret unwrapped. */
const toCredentials = (props: PhoneProviderProps): Record<string, unknown> =>
  props.authToken === undefined ? {} : { auth_token: plainValue(props.authToken) };

const hashCredentials = (credentials: Record<string, unknown>) =>
  sha256(
    JSON.stringify(["alchemy:auth0-phone-provider-credentials", credentials.auth_token ?? null]),
  );

/** The provider with this ID; `undefined` when missing. */
const getProvider = (id: string) =>
  auth0.getPhoneProvider({ id }).pipe(
    Effect.map((provider) => provider as unknown as Observed | undefined),
    Effect.catchTag("PhoneProviderNotFound", () => Effect.succeed(undefined)),
  );

/** The tenant's provider; `undefined` when it has none. */
const getTenantProvider = auth0
  .getBrandingPhoneProviders({})
  .pipe(Effect.map(({ providers }) => (providers?.[0] as Observed | undefined) ?? undefined));

/**
 * The tenant's provider after a create answered 409. The list lags a
 * create by about a second (observed 2026-12-11), so it is read again
 * until the provider shows, at most 8 times over about 4 seconds.
 */
const getConflictingProvider = getTenantProvider.pipe(
  Effect.repeat({
    schedule: Schedule.spaced("500 millis"),
    until: (found) => found !== undefined,
    times: 8,
  }),
);

/** By the ID in state, else the tenant's provider. */
const observe = Effect.fn(function* (providerId: string | undefined) {
  if (providerId !== undefined) {
    const byId = yield* getProvider(providerId);
    if (byId !== undefined) return byId;
  }
  return yield* getTenantProvider;
});

/** A provider's settings without its credentials, to write back later. */
const snapshot = (provider: Observed): Record<string, unknown> => ({
  disabled: provider.disabled ?? false,
  configuration: provider.configuration ?? null,
});

const toAttrs = (
  provider: Observed,
  created: boolean,
  captured: Record<string, unknown> | undefined,
  credentialsHash: string | undefined,
): PhoneProviderAttributes => ({
  providerId: provider.id as string,
  name: provider.name as string,
  channel: provider.channel as string | undefined,
  disabled: provider.disabled as boolean | undefined,
  configuration: provider.configuration as Record<string, unknown> | undefined,
  credentialsHash,
  created,
  captured,
});

export const PhoneProviderProvider = () =>
  Provider.succeed(PhoneProvider, {
    stables: ["providerId"],
    // One provider per tenant, and no marker to tell whose it is: nuke
    // never deletes it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // PATCH refuses a new service (409); a tenant holds one provider, so
      // the old one goes first.
      if (news.name !== olds.name) return { action: "replace", deleteFirst: true } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const provider = yield* observe(output?.providerId);
      if (provider === undefined) return undefined;
      if (output !== undefined && provider.id === output.providerId) {
        return toAttrs(provider, output.created, output.captured, output.credentialsHash);
      }
      // A provider the stack has no state for: someone else's, refused
      // unless adopted. Adopting it captures its settings to write back.
      return Unowned(toAttrs(provider, false, snapshot(provider), undefined));
    }),

    // Singletons are never listed: nuke never deletes the provider.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const configuration = toConfiguration(news.configuration);
      const credentials = toCredentials(news);
      const disabled = news.disabled ?? false;
      const credentialsHash = yield* hashCredentials(credentials);

      // Observe: by the ID in state, else the tenant's provider.
      let provider = yield* observe(output?.providerId);
      let created = output?.created ?? false;
      let captured = output?.captured;

      // Ensure: create when the tenant has none. A tenant holds one
      // provider: a concurrent create answers 409, take the one that won.
      if (provider === undefined) {
        const made = yield* auth0
          .createPhoneProvider({
            name: news.name,
            disabled,
            configuration: configuration as unknown as auth0.PhoneProviderConfiguration,
            credentials,
          })
          .pipe(
            Effect.map((createdProvider) => ({
              provider: createdProvider as unknown as Observed,
              fresh: true,
            })),
            Effect.catchTag("PhoneProviderAlreadyExists", (conflict) =>
              getConflictingProvider.pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({ provider: found, fresh: false }),
                ),
              ),
            ),
          );
        if (made.fresh) return toAttrs(made.provider, true, undefined, credentialsHash);
        provider = made.provider;
        created = false;
        captured ??= snapshot(provider);
      } else if (output === undefined || provider.id !== output.providerId) {
        // A provider found without state is a pre-existing one: write it
        // back on delete.
        created = false;
        captured ??= snapshot(provider);
      }

      // Sync: PATCH the settings and credentials when anything differs.
      if (
        provider.disabled !== disabled ||
        !sameConfiguration(provider.configuration, configuration) ||
        credentialsHash !== output?.credentialsHash
      ) {
        provider = (yield* auth0.updatePhoneProvider({
          id: provider.id as string,
          disabled,
          configuration: configuration as unknown as auth0.PhoneProviderConfiguration,
          credentials,
        })) as unknown as Observed;
      }
      return toAttrs(provider, created, captured, credentialsHash);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.created) {
        // Auth0 answers 404 for a provider that is already gone.
        yield* auth0
          .deletePhoneProvider({ id: output.providerId })
          .pipe(Effect.catchTag("PhoneProviderNotFound", () => Effect.void));
        return;
      }
      // An adopted provider is never deleted: write back its settings from
      // before the stack (not its auth token, which Auth0 never returned).
      const captured = output.captured;
      if (captured === undefined) return;
      const provider = yield* getProvider(output.providerId);
      if (provider === undefined) return;
      const body: Record<string, unknown> = {};
      if (provider.disabled !== captured.disabled) body.disabled = captured.disabled;
      if (
        captured.configuration !== null &&
        !sameConfiguration(provider.configuration, captured.configuration)
      ) {
        body.configuration = captured.configuration;
      }
      if (Object.keys(body).length > 0) {
        yield* auth0.updatePhoneProvider({
          id: output.providerId,
          ...body,
        } as auth0.UpdatePhoneProviderRequest);
      }
    }),
  });
