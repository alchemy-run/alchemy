import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { sameValue } from "./internal/Compare.ts";
import type { Providers } from "./Providers.ts";

/** An email delivery service Auth0 can send through. */
export type EmailProviderName = auth0.EmailProviderNameEnum;

/** A secret credential: a plain string or a `Redacted` one from config. */
export type EmailProviderSecret = string | Redacted.Redacted<string>;

/**
 * The provider's credentials. Each provider takes its own fields:
 *
 * - `smtp`: `smtpHost`, `smtpPort`, `smtpUser`, `smtpPass`
 * - `sendgrid`, `mandrill`, `resend`: `apiKey`
 * - `sparkpost`: `apiKey`, `region?` (`"eu"`)
 * - `mailgun`: `apiKey`, `domain`, `region?` (`"eu"`)
 * - `ses`: `accessKeyId`, `secretAccessKey`, `region`
 * - `azure_cs`: `connectionString`
 * - `ms365`: `tenantId`, `clientId`, `clientSecret`
 * - `custom`: none (a `custom-email-provider` Action sends the mail)
 *
 * Auth0 never returns the secret fields, so Alchemy detects a change
 * against a hash of what it last sent.
 */
export interface EmailProviderCredentials {
  /** API key (SendGrid, Mandrill, Resend, SparkPost, Mailgun). */
  apiKey?: EmailProviderSecret;
  /** AWS access key ID (SES). */
  accessKeyId?: EmailProviderSecret;
  /** AWS secret access key (SES). */
  secretAccessKey?: EmailProviderSecret;
  /** AWS region (SES), or `"eu"` for SparkPost and Mailgun's EU regions. */
  region?: string;
  /** SMTP host. */
  smtpHost?: string;
  /** SMTP port. */
  smtpPort?: number;
  /** SMTP user name. */
  smtpUser?: string;
  /** SMTP password. */
  smtpPass?: EmailProviderSecret;
  /** Mailgun sending domain. */
  domain?: string;
  /** Azure Communication Services connection string. */
  connectionString?: EmailProviderSecret;
  /** Microsoft 365 tenant ID. */
  tenantId?: string;
  /** Microsoft 365 client ID. */
  clientId?: string;
  /** Microsoft 365 client secret. */
  clientSecret?: EmailProviderSecret;
}

/**
 * Provider-specific sending settings, e.g. `{ headers: {
 * "X-SES-Configuration-Set": "auth0" } }` for SMTP or `{ message: {
 * configuration_set_name: "auth0" } }` for SES.
 */
export type EmailProviderSettings = auth0.EmailSpecificProviderSettingsWithAdditionalProperties;

export interface EmailProviderProps {
  /** The delivery service. Changing it updates the provider in place. */
  name: EmailProviderName;
  /**
   * Whether Auth0 sends through this provider. When it is disabled Auth0
   * uses its own test provider.
   * @default true
   */
  enabled?: boolean;
  /** The address emails come from when a template sets none. */
  defaultFromAddress?: string;
  /** The service's credentials (see {@link EmailProviderCredentials}). */
  credentials?: EmailProviderCredentials;
  /** Provider-specific sending settings. */
  settings?: EmailProviderSettings;
}

export interface EmailProviderAttributes {
  /** The delivery service. */
  name: string;
  /** Whether Auth0 sends through this provider. */
  enabled: boolean | undefined;
  /** The address emails come from when a template sets none. */
  defaultFromAddress: string | undefined;
  /** The provider's settings. */
  settings: Record<string, unknown> | undefined;
  /** The credential fields Auth0 returns (host, port, user, region): never a secret. */
  credentials: Record<string, unknown> | undefined;
  /**
   * SHA-256 of the credentials Alchemy last sent. Auth0 never returns
   * secret values, so a change is detected against this hash; the
   * credentials themselves are never stored.
   */
  credentialsHash: string | undefined;
  /**
   * Whether this stack created the provider. A provider it adopted is
   * written back to {@link captured} on delete instead of being deleted.
   */
  created: boolean;
  /**
   * The adopted provider's settings before this stack changed them
   * (`name`, `enabled`, `default_from_address`, `settings` and the
   * credential fields Auth0 returns), keyed by Management API field name.
   */
  captured: Record<string, unknown> | undefined;
}

export type EmailProvider = Resource<
  "Auth0.EmailProvider",
  EmailProviderProps,
  EmailProviderAttributes,
  never,
  Providers
>;

/**
 * The tenant's email delivery provider: the service (SMTP, SendGrid,
 * Mailgun, SES, …) Auth0 sends verification, password reset and other
 * emails through.
 *
 * A tenant holds at most one provider. When the tenant has none, the
 * stack creates it and destroying the stack deletes it, so Auth0 goes
 * back to its own test provider. A provider that already exists is not
 * the stack's: deploying refuses it unless you pass `--adopt`. An adopted
 * provider is never deleted: destroying the stack writes back its
 * `enabled`, `defaultFromAddress` and `settings`. Its credentials can't be
 * written back (Auth0 never returns secrets), so it keeps the ones this
 * stack set. Every prop updates in place. `alchemy nuke` never deletes the
 * provider.
 *
 * @see https://auth0.com/docs/customize/email/smtp-email-providers
 *
 * ### Sending through a service
 * **Example:** SendGrid with a key from config
 * ```typescript
 * yield* Auth0.EmailProvider("Email", {
 *   name: "sendgrid",
 *   defaultFromAddress: "no-reply@acme.com",
 *   credentials: { apiKey: yield* Config.Redacted("SENDGRID_API_KEY") },
 * });
 * ```
 *
 * **Example:** Your own SMTP server
 * ```typescript
 * yield* Auth0.EmailProvider("Email", {
 *   name: "smtp",
 *   defaultFromAddress: "no-reply@acme.com",
 *   credentials: {
 *     smtpHost: "smtp.acme.com",
 *     smtpPort: 587,
 *     smtpUser: "auth0",
 *     smtpPass: yield* Config.Redacted("SMTP_PASSWORD"),
 *   },
 * });
 * ```
 *
 * **Example:** Amazon SES with a configuration set
 * ```typescript
 * yield* Auth0.EmailProvider("Email", {
 *   name: "ses",
 *   defaultFromAddress: "no-reply@acme.com",
 *   credentials: {
 *     accessKeyId: yield* Config.Redacted("SES_ACCESS_KEY_ID"),
 *     secretAccessKey: yield* Config.Redacted("SES_SECRET_ACCESS_KEY"),
 *     region: "us-east-1",
 *   },
 *   settings: { message: { configuration_set_name: "auth0" } },
 * });
 * ```
 *
 * @resource
 * @product Emails
 */
export const EmailProvider = Resource<EmailProvider>("Auth0.EmailProvider");

/** Prop name → Management API credential field. */
const CREDENTIAL_FIELDS: Record<keyof EmailProviderCredentials, string> = {
  apiKey: "api_key",
  accessKeyId: "accessKeyId",
  secretAccessKey: "secretAccessKey",
  region: "region",
  smtpHost: "smtp_host",
  smtpPort: "smtp_port",
  smtpUser: "smtp_user",
  smtpPass: "smtp_pass",
  domain: "domain",
  connectionString: "connectionString",
  tenantId: "tenantId",
  clientId: "clientId",
  clientSecret: "clientSecret",
};

/** The credential fields Auth0 never returns. */
const SECRET_FIELDS = new Set([
  "api_key",
  "accessKeyId",
  "secretAccessKey",
  "smtp_pass",
  "connectionString",
  "clientSecret",
]);

/** Every field `getProvider` can return. */
const FIELDS = "name,enabled,default_from_address,credentials,settings";

type Observed = Record<string, unknown>;

const plainValue = (value: unknown) => (Redacted.isRedacted(value) ? Redacted.value(value) : value);

/** The credentials in Management API shape, secrets unwrapped. */
const wireCredentials = (
  credentials: EmailProviderCredentials | undefined,
): Record<string, unknown> | undefined => {
  if (credentials === undefined) return undefined;
  const body: Record<string, unknown> = {};
  for (const [prop, wire] of Object.entries(CREDENTIAL_FIELDS)) {
    const value = credentials[prop as keyof EmailProviderCredentials];
    if (value !== undefined) body[wire] = plainValue(value);
  }
  return body;
};

/** The PATCH/POST body the props describe (credentials included). */
const toBody = (props: EmailProviderProps): Record<string, unknown> => {
  const body: Record<string, unknown> = { name: props.name, enabled: props.enabled ?? true };
  if (props.defaultFromAddress !== undefined) body.default_from_address = props.defaultFromAddress;
  const credentials = wireCredentials(props.credentials);
  if (credentials !== undefined) body.credentials = credentials;
  if (props.settings !== undefined) body.settings = props.settings;
  return body;
};

/** A hash of the credentials the props set. */
const hashCredentials = (credentials: Record<string, unknown> | undefined) =>
  credentials === undefined
    ? Effect.succeed(undefined)
    : sha256(
        JSON.stringify([
          "alchemy:auth0-email-provider-credentials",
          Object.keys(credentials)
            .sort()
            .map((key) => [key, credentials[key]]),
        ]),
      );

/** The credential fields `getProvider` returns: never a secret. */
const publicCredentials = (credentials: unknown): Record<string, unknown> | undefined => {
  if (credentials === null || typeof credentials !== "object") return undefined;
  return Object.fromEntries(
    Object.entries(credentials as Record<string, unknown>).filter(
      ([key]) => !SECRET_FIELDS.has(key),
    ),
  );
};

/** The tenant's provider; `undefined` when it has none. */
const observe = auth0.getProvider({ fields: FIELDS, include_fields: true }).pipe(
  Effect.map((provider) => provider as Observed | undefined),
  Effect.catchTag("EmailProviderNotConfigured", () => Effect.succeed(undefined)),
);

/** A provider's settings without secrets, to write back later. */
const snapshot = (provider: Observed): Record<string, unknown> => ({
  name: provider.name,
  enabled: provider.enabled,
  default_from_address: provider.default_from_address ?? null,
  settings: provider.settings ?? null,
  credentials: publicCredentials(provider.credentials) ?? null,
});

/**
 * Whether the provider already matches the props: each field the props
 * set, and the credential fields Auth0 returns (the secrets are compared
 * by hash elsewhere).
 */
const matches = (provider: Observed, desired: Record<string, unknown>): boolean => {
  const { credentials, ...rest } = desired;
  if (!sameValue(provider, rest)) return false;
  const observed = (provider.credentials ?? {}) as Record<string, unknown>;
  return Object.entries((credentials ?? {}) as Record<string, unknown>).every(
    ([key, value]) => SECRET_FIELDS.has(key) || !(key in observed) || observed[key] === value,
  );
};

const toAttrs = (
  provider: Observed,
  created: boolean,
  captured: Record<string, unknown> | undefined,
  credentialsHash: string | undefined,
): EmailProviderAttributes => ({
  name: provider.name as string,
  enabled: provider.enabled as boolean | undefined,
  defaultFromAddress: provider.default_from_address as string | undefined,
  settings: provider.settings as Record<string, unknown> | undefined,
  credentials: publicCredentials(provider.credentials),
  credentialsHash,
  created,
  captured,
});

export const EmailProviderProvider = () =>
  Provider.succeed(EmailProvider, {
    // One provider per tenant, and no marker to tell whose it is: nuke
    // never deletes it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every prop updates in place (PATCH also changes the service).
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const provider = yield* observe;
      if (provider === undefined) return undefined;
      if (output !== undefined) {
        return toAttrs(provider, output.created, output.captured, output.credentialsHash);
      }
      // A provider the stack has no state for: someone else's, refused
      // unless adopted. Adopting it captures its settings to write back.
      return Unowned(toAttrs(provider, false, snapshot(provider), undefined));
    }),

    // Singletons are never listed: nuke never deletes the provider.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const desired = toBody(news);
      const credentialsHash = yield* hashCredentials(
        desired.credentials as Record<string, unknown> | undefined,
      );

      // Observe the tenant's provider.
      let provider = yield* observe;
      let created = output?.created ?? false;
      let captured = output?.captured;

      // Ensure: create when the tenant has none. A tenant holds one
      // provider: a concurrent create answers 409, take the one that won.
      if (provider === undefined) {
        const made = yield* auth0
          .postProvider(desired as unknown as auth0.PostProviderRequest)
          .pipe(
            Effect.map((createdProvider) => ({
              provider: createdProvider as Observed,
              fresh: true,
            })),
            Effect.catchTag("EmailProviderAlreadyConfigured", (conflict) =>
              observe.pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({ provider: found, fresh: false }),
                ),
              ),
            ),
          );
        if (made.fresh) {
          created = true;
          captured = undefined;
          return toAttrs(made.provider, created, captured, credentialsHash);
        }
        provider = made.provider;
        created = false;
        captured ??= snapshot(provider);
      } else if (output === undefined) {
        // A provider found without state is a pre-existing one: write it
        // back on delete.
        captured ??= snapshot(provider);
      }

      // Sync: one PATCH with every prop (credentials included) when a
      // field differs or the credentials changed.
      if (!matches(provider, desired) || credentialsHash !== output?.credentialsHash) {
        provider = (yield* auth0.patchProvider(
          desired as unknown as auth0.PatchProviderRequest,
        )) as Observed;
      }
      return toAttrs(provider, created, captured, credentialsHash);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.created) {
        // Auth0 answers 204 when there is no provider.
        yield* auth0.deleteProvider({});
        return;
      }
      // An adopted provider is never deleted: write back its settings from
      // before the stack. Its credentials (and so its service) can't be,
      // Auth0 never returned the secrets.
      const captured = output.captured;
      if (captured === undefined) return;
      const provider = yield* observe;
      if (provider === undefined) return;
      const body: Record<string, unknown> = {};
      if (captured.enabled !== undefined && provider.enabled !== captured.enabled) {
        body.enabled = captured.enabled;
      }
      const from = captured.default_from_address ?? "";
      if ((provider.default_from_address ?? "") !== from) body.default_from_address = from;
      // Settings belong to the service: write them back only to the same one.
      if (provider.name === captured.name && !sameValue(provider.settings, captured.settings)) {
        body.settings = captured.settings;
      }
      if (Object.keys(body).length > 0) {
        yield* auth0.patchProvider(body as auth0.PatchProviderRequest);
      }
    }),
  });
