import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import {
  type Captured,
  captureFields,
  changedFields,
  hasFields,
  mergeBodies,
  releaseFields,
  restoreBody,
} from "./internal/Singleton.ts";
import type { Providers } from "./Providers.ts";

type Settings = auth0.PatchSettingsRequest;
type Field<K extends keyof Settings> = NonNullable<Settings[K]>;

/**
 * The tenant settings a stack manages. Every field is optional: only the
 * fields given are managed, and every other setting is left as it is.
 */
export interface TenantProps {
  /** Friendly name of the tenant, shown in the dashboard and on the login page. */
  friendlyName?: string;
  /**
   * URL of the tenant's logo (recommended size 150x150), shown on the login
   * page. The same setting as {@link Branding}'s `logoUrl`.
   */
  pictureUrl?: string;
  /** End-user support email address. */
  supportEmail?: string;
  /** End-user support URL. */
  supportUrl?: string;
  /** URLs Auth0 may redirect to after logout, for applications that set none. */
  allowedLogoutUrls?: string[];
  /**
   * Hours a session stays valid, whatever the user does (Auth0's "Require
   * log in after").
   * @default 168
   */
  sessionLifetime?: number;
  /**
   * Hours a session may stay inactive before the user must log in again.
   * @default 72
   */
  idleSessionLifetime?: number;
  /**
   * Hours an ephemeral (non-persistent) session stays valid.
   * @default 72
   */
  ephemeralSessionLifetime?: number;
  /**
   * Hours an ephemeral (non-persistent) session may stay inactive.
   * @default 24
   */
  idleEphemeralSessionLifetime?: number;
  /**
   * Default audience (API identifier) of access tokens when an
   * authorization request names none. The Management API uses no default
   * audience, so changing this never affects Alchemy's own deploys.
   */
  defaultAudience?: string;
  /**
   * Name of the connection used for password grants at `/oauth/token`
   * (LDAP, AD, database, passwordless, Entra ID or ADFS).
   */
  defaultDirectory?: string;
  /** Default absolute redirection URI (HTTPS), used when a login starts outside an application. */
  defaultRedirectionUri?: string;
  /** Locales the login pages support, the first being the default. */
  enabledLocales?: Field<"enabled_locales">;
  /** Node version Actions run on, e.g. `"22"`. */
  sandboxVersion?: string;
  /** Node version Rules and Hooks run on. */
  legacySandboxVersion?: string;
  /** Tenant feature flags. Only the flags given are managed. */
  flags?: Field<"flags">;
  /** Custom password change page. */
  changePassword?: Field<"change_password">;
  /** Custom Guardian (MFA) page. */
  guardianMfaPage?: Field<"guardian_mfa_page">;
  /** Error page shown when Auth0 can't redirect back to the application. */
  errorPage?: Field<"error_page">;
  /** Device Authorization Flow settings (user code charset and mask). */
  deviceFlow?: Field<"device_flow">;
  /** Default token quota of clients and organizations. */
  defaultTokenQuota?: Field<"default_token_quota">;
  /** Access token settings of the tenant. */
  accessToken?: Field<"access_token">;
  /** Security headers (Content Security Policy, X-XSS-Protection) of the login pages. */
  securityHeaders?: Field<"security_headers">;
  /** Session cookie mode: `persistent` or `non-persistent`. */
  sessionCookie?: Field<"session_cookie">;
  /** Session settings, e.g. OIDC back-channel logout of sessions. */
  sessions?: Field<"sessions">;
  /** OpenID Connect logout settings. */
  oidcLogout?: Field<"oidc_logout">;
  /** Mutual TLS settings. */
  mtls?: Field<"mtls">;
  /** Whether post-login Actions may customize the MFA factors. */
  customizeMfaInPostloginAction?: boolean;
  /** Whether authentication endpoints accept an organization's name instead of its ID. */
  allowOrganizationNameInAuthenticationApi?: boolean;
  /** Authentication Context Class Reference values the tenant supports. */
  acrValuesSupported?: string[];
  /** Whether Pushed Authorization Requests (PAR) are enabled. */
  pushedAuthorizationRequestsSupported?: boolean;
  /** Whether authorization responses carry the `iss` parameter. */
  authorizationResponseIssParameterSupported?: boolean;
  /** Whether every DPoP-bound refresh token of a public client is strictly bound (RFC 9449). */
  dpopStrictRefreshTokenBinding?: boolean;
  /** Whether logins redirecting to a non-verifiable callback URI skip the confirmation prompt. */
  skipNonVerifiableCallbackUriConfirmationPrompt?: boolean;
  /** How the `resource` parameter of authorization requests is handled. */
  resourceParameterProfile?: Field<"resource_parameter_profile">;
  /** Whether clients can be identified by a client ID metadata document URL. */
  clientIdMetadataDocumentSupported?: boolean;
  /** Whether clients are registered dynamically from a client ID metadata document URL. */
  clientIdMetadataDocumentDynamicRegistrationSupported?: boolean;
  /** Whether Auth0 Guide (AI assistance) is enabled. */
  enableAiGuide?: boolean;
  /** Whether the Phone Consolidated Experience is enabled. */
  phoneConsolidatedExperience?: boolean;
  /** Whether logout logs carry session metadata. */
  includeSessionMetadataInTenantLogs?: boolean;
  /** Security mode of Dynamic Client Registration. */
  dynamicClientRegistrationSecurityMode?: Field<"dynamic_client_registration_security_mode">;
  /** Country codes allowed or blocked for phone numbers. */
  countryCodes?: Field<"country_codes">;
  /** Company domains of the Personal Agent Protocol. */
  personalAgentProtocolCompanyDomains?: Field<"personal_agent_protocol_company_domains">;
}

export interface TenantAttributes extends TenantProps {
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name (`null` for a setting Auth0 did not
   * return). `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type Tenant = Resource<"Auth0.Tenant", TenantProps, TenantAttributes, never, Providers>;

/**
 * The settings of the Auth0 tenant the deploy's credentials reach: its
 * name, logo and support contacts, session lifetimes, default audience and
 * directory, login page locales, feature flags and protocol options.
 *
 * The tenant always exists, so the resource never creates or deletes it.
 * It manages only the settings given in its props: on the first deploy it
 * records each one's current value, and destroying the stack writes those
 * values back. A setting removed from the props is written back on the
 * next deploy. Settings the stack never set are never written. A setting
 * Auth0 did not return before the stack set it is written back as its
 * empty value (`""` for a name or URL, Auth0's default for a session
 * lifetime, no logo); others are left as they are.
 *
 * `pictureUrl` is the same setting as {@link Branding}'s `logoUrl`: set
 * the logo in one of the two resources only.
 *
 * One `Auth0.Tenant` per tenant: two stacks managing the same setting
 * would each restore their own capture.
 *
 * @see https://auth0.com/docs/get-started/tenant-settings
 *
 * ### Configuring the tenant
 * **Example:** Name and support contacts
 * ```typescript
 * yield* Auth0.Tenant("Tenant", {
 *   friendlyName: "Acme",
 *   pictureUrl: "https://acme.com/logo.png",
 *   supportEmail: "support@acme.com",
 *   supportUrl: "https://acme.com/support",
 * });
 * ```
 *
 * ### Sessions
 * **Example:** Shorter sessions
 * ```typescript
 * yield* Auth0.Tenant("Tenant", {
 *   sessionLifetime: 24,
 *   idleSessionLifetime: 8,
 *   sessionCookie: { mode: "non-persistent" },
 * });
 * ```
 *
 * ### Login pages
 * **Example:** Supported languages and logout URLs
 * ```typescript
 * yield* Auth0.Tenant("Tenant", {
 *   enabledLocales: ["en", "fr", "de"],
 *   allowedLogoutUrls: ["https://acme.com"],
 * });
 * ```
 *
 * @resource
 * @product Tenant Settings
 */
export const Tenant = Resource<Tenant>("Auth0.Tenant");

/** Every prop, in the order the Management API documents them. */
const FIELDS = [
  "friendlyName",
  "pictureUrl",
  "supportEmail",
  "supportUrl",
  "allowedLogoutUrls",
  "sessionLifetime",
  "idleSessionLifetime",
  "ephemeralSessionLifetime",
  "idleEphemeralSessionLifetime",
  "defaultAudience",
  "defaultDirectory",
  "defaultRedirectionUri",
  "enabledLocales",
  "sandboxVersion",
  "legacySandboxVersion",
  "flags",
  "changePassword",
  "guardianMfaPage",
  "errorPage",
  "deviceFlow",
  "defaultTokenQuota",
  "accessToken",
  "securityHeaders",
  "sessionCookie",
  "sessions",
  "oidcLogout",
  "mtls",
  "customizeMfaInPostloginAction",
  "allowOrganizationNameInAuthenticationApi",
  "acrValuesSupported",
  "pushedAuthorizationRequestsSupported",
  "authorizationResponseIssParameterSupported",
  "dpopStrictRefreshTokenBinding",
  "skipNonVerifiableCallbackUriConfirmationPrompt",
  "resourceParameterProfile",
  "clientIdMetadataDocumentSupported",
  "clientIdMetadataDocumentDynamicRegistrationSupported",
  "enableAiGuide",
  "phoneConsolidatedExperience",
  "includeSessionMetadataInTenantLogs",
  "dynamicClientRegistrationSecurityMode",
  "countryCodes",
  "personalAgentProtocolCompanyDomains",
] as const satisfies ReadonlyArray<keyof TenantProps>;

/** `friendlyName` → `friendly_name`. */
const wireName = (field: string): string =>
  field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** The settings the props set, keyed by Management API field name. */
const toWire = (props: TenantProps | undefined): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const value = props?.[field];
    if (value !== undefined) body[wireName(field)] = value;
  }
  return body;
};

/**
 * What clears a setting Auth0 did not return: the empty string for names
 * and URLs (Auth0 accepts `""` and rejects `null`), Auth0's documented
 * default for session lifetimes, an empty list for logout URLs. Anything
 * else is left as it is.
 */
const unset = (path: string): unknown => {
  switch (path) {
    case "picture_url":
      // Cleared through the branding API (see `write`).
      return null;
    case "friendly_name":
    case "support_email":
    case "support_url":
    case "default_audience":
    case "default_directory":
      return "";
    case "allowed_logout_urls":
      return [];
    case "session_lifetime":
      return 168;
    case "idle_session_lifetime":
    case "ephemeral_session_lifetime":
      return 72;
    case "idle_ephemeral_session_lifetime":
      return 24;
    // A new tenant has the flag on, and Auth0 does not return it (observed
    // 2026-12-15): leaving it off would stop new applications from being
    // enabled on every connection.
    case "flags.enable_client_connections":
      return true;
    default:
      return undefined;
  }
};

/** Of an object setting (`flags`), only the keys the props set, so that drift ignores the others. */
const managedPart = (managed: unknown, observed: unknown): unknown =>
  Predicate.isObject(managed) && Predicate.isObject(observed)
    ? Object.fromEntries(Object.entries(observed).filter(([key]) => key in managed))
    : observed;

const toAttrs = (
  managed: Record<string, unknown>,
  observed: Record<string, unknown>,
  captured: Captured,
): TenantAttributes => {
  const attrs: Record<string, unknown> = { captured };
  for (const field of FIELDS) {
    const wire = wireName(field);
    if (wire in managed && observed[wire] !== undefined) {
      attrs[field] = managedPart(managed[wire], observed[wire]);
    }
  }
  return attrs as unknown as TenantAttributes;
};

const observe = auth0
  .tenantSettingsRoute({})
  // Auth0 leaves out `flags` it never set: without them, a flag would be
  // captured as "no flags" and not written back on destroy.
  .pipe(Effect.map((settings) => ({ flags: {}, ...settings }) as Record<string, unknown>));

/**
 * PATCH the settings and return them. The tenant's `picture_url` is the
 * branding's `logo_url`: tenant settings reject `null` for it, so a logo
 * that was not set before the stack is cleared through `PATCH /branding`.
 */
const write = Effect.fn(function* (body: Record<string, unknown>) {
  const { picture_url: picture, ...rest } = body;
  if (picture === null) {
    yield* auth0.updateBranding({ logo_url: null });
  } else if (picture !== undefined) {
    rest.picture_url = picture;
  }
  if (hasFields(rest)) {
    const settings = yield* auth0.patchSettings(rest as Settings);
    if (picture !== null) return settings as Record<string, unknown>;
  }
  return yield* observe;
});

export const TenantProvider = () =>
  Provider.succeed(Tenant, {
    // The tenant always exists: nuke never resets its settings.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const managed = toWire(olds);
      const observed = yield* observe;
      // A singleton always exists and has no owner to check. Without state,
      // the current values are the best capture there is.
      return toAttrs(managed, observed, output?.captured ?? captureFields({}, managed, observed));
    }),

    // Singletons are never listed: nuke never resets tenant settings.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const desired = toWire(news);
      // Observe the settings, and capture each managed one the first time
      // the stack sets it.
      const observed = yield* observe;
      const { kept, released } = releaseFields(
        captureFields(output?.captured, desired, observed),
        desired,
      );
      // Sync: write back what the props no longer set, and the props'
      // values that differ from Auth0's.
      const body = mergeBodies(
        changedFields(observed, restoreBody(released, unset)),
        changedFields(observed, desired),
      );
      const current = hasFields(body) ? yield* write(body) : observed;
      return toAttrs(desired, current, kept);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Write back the values captured before the stack set them.
      const observed = yield* observe;
      const body = changedFields(observed, restoreBody(output.captured ?? {}, unset));
      if (hasFields(body)) yield* write(body);
    }),
  });
