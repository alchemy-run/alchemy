import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import { isExpr } from "alchemy/Output";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { currentTenant, ProtectedAuth0Object, toRedacted } from "./internal/Tenant.ts";
import {
  desiredMetadata,
  hasOwnMarkers,
  isAlchemyManaged,
  metadataPatch,
  userMetadata,
} from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * The kind of application. `non_interactive` is a Machine to Machine
 * application (client-credentials grant); `spa`, `regular_web` and `native`
 * are user-facing applications.
 */
export type ClientAppType = auth0.ClientAppTypeEnum;

export interface ClientProps {
  /**
   * Name of the application, shown on the login page and in the dashboard.
   * Must not contain `<` or `>`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /** Free-text description (max 140 characters). */
  description?: string;
  /**
   * Kind of application: `spa`, `regular_web`, `native`, `non_interactive`
   * (Machine to Machine), or `resource_server` (the client of an API, with
   * `resourceServerIdentifier`). Auth0 refuses `grantTypes` on a
   * `resource_server` client.
   */
  appType?: ClientAppType;
  /** URLs Auth0 may redirect to after login. */
  callbacks?: string[];
  /** URLs Auth0 may redirect to after logout. */
  allowedLogoutUrls?: string[];
  /** Origins allowed for web message response mode, cross-origin login and the device flow. */
  webOrigins?: string[];
  /** Origins allowed to call Auth0 from JavaScript (CORS). Defaults to the callback URLs' origins. */
  allowedOrigins?: string[];
  /**
   * Grant types the application may use, e.g. `authorization_code`,
   * `refresh_token`, `client_credentials`.
   */
  grantTypes?: string[];
  /**
   * How the application authenticates at the token endpoint: `none` (public
   * clients), `client_secret_post` or `client_secret_basic`.
   */
  tokenEndpointAuthMethod?: auth0.ClientTokenEndpointAuthMethodEnum;
  /** Whether the application is first-party (yours) rather than third-party. */
  isFirstParty?: boolean;
  /** Whether the application follows strict OIDC conformance. */
  oidcConformant?: boolean;
  /** Whether the application may use cross-origin authentication. */
  crossOriginAuthentication?: boolean;
  /** URL of the application's own login route, for flows Auth0 starts. Must be HTTPS. */
  initiateLoginUri?: string;
  /** URL of a 150×150 logo for the login page. */
  logoUri?: string;
  /**
   * ID token settings: lifetime (`lifetime_in_seconds`), signing algorithm
   * (`alg`), as the Management API takes them.
   */
  jwtConfiguration?: auth0.ClientJwtConfiguration;
  /** Refresh token rotation and expiration, as the Management API takes it. */
  refreshToken?: auth0.ClientRefreshTokenConfiguration;
  /** Whether users log in to the application through Organizations: `deny`, `allow` or `require`. */
  organizationUsage?: auth0.ClientOrganizationUsageEnum;
  /** What the login flow does when an organization is required: `no_prompt`, `pre_login_prompt` or `post_login_prompt`. */
  organizationRequireBehavior?: auth0.ClientOrganizationRequireBehaviorEnum;
  /** Native app settings (Android and iOS), as the Management API takes them. */
  mobile?: auth0.ClientMobile;
  /** Native social login settings (Sign in with Apple, Facebook), as the Management API takes them. */
  nativeSocialLogin?: auth0.NativeSocialLogin;
  /** Add-ons (SAML, WS-Fed and others), as the Management API takes them. */
  addons?: auth0.ClientAddons;
  /**
   * Your own metadata (`client_metadata`), readable by Actions. Auth0 allows
   * 10 keys per application and Alchemy uses 3 (`alchemy::stack`,
   * `alchemy::stage`, `alchemy::id`), so 7 are left. Values are at most 255
   * characters. A key removed here is removed from the application.
   */
  metadata?: Record<string, string>;
  /**
   * Identifier of the resource server (API) this application represents, for
   * the client a ResourceServer owns. Set on create only: changing it
   * replaces the application.
   */
  resourceServerIdentifier?: string;
  /**
   * Token exchanges the application may perform, e.g.
   * `{ allow_any_profile_of_type: ["on_behalf_of_token_exchange"] }` for the
   * client of an API (`appType: "resource_server"`) that acts for its user:
   * it exchanges the user's access token for a token for another API.
   * Removing the prop turns token exchange off.
   */
  tokenExchange?: auth0.ClientTokenExchangeConfiguration;
}

export interface ClientAttributes {
  /** The application's client ID. */
  clientId: string;
  /**
   * The application's client secret, for confidential applications
   * (`regular_web`, `non_interactive`). `undefined` for public ones.
   */
  clientSecret: Redacted.Redacted<string> | undefined;
  /** Name of the application. */
  name: string;
  /** Kind of application. */
  appType: ClientAppType | undefined;
  /** Grant types the application may use. */
  grantTypes: string[];
  /** Callback URLs. */
  callbacks: string[];
  /** Your own metadata, without Alchemy's markers. */
  metadata: Record<string, string>;
  /** Token exchanges the application may perform. */
  tokenExchange: auth0.ClientTokenExchangeConfiguration | undefined;
  /** Tenant domain, for SDK configuration (`https://<domain>`). */
  domain: string;
  /**
   * The settings the props declare that Auth0 no longer holds, by Management
   * API field name (e.g. `callbacks` after a dashboard edit); empty after a
   * deploy. Drift compares attributes, so this makes it see every declared
   * setting, including those no other attribute holds. Only names, so state
   * holds no secret.
   */
  outOfSync: string[];
}

/** Props for {@link Client.lookup}: find an application this stack doesn't manage. */
export interface ClientLookup {
  /** The application's client ID. */
  clientId: string;
}

export type Client = Resource<
  "Auth0.Client",
  ClientProps,
  ClientAttributes,
  never,
  Providers,
  ClientLookup
>;

/**
 * An Auth0 application (client): a single-page app, a regular web app, a
 * native app, or a Machine to Machine application that calls an API with
 * the client-credentials grant.
 *
 * Every setting updates in place except `resourceServerIdentifier`, which
 * replaces the application. The client secret of a confidential application
 * is an attribute, kept `Redacted`.
 *
 * Alchemy marks the applications it creates with three `client_metadata`
 * keys (`alchemy::stack`, `alchemy::stage`, `alchemy::id`); an application
 * without them is never listed, adopted without `--adopt`, or deleted by
 * nuke. The application the deploy itself authenticates as and the global
 * "All Applications" client are never changed or deleted.
 *
 * @see https://auth0.com/docs/get-started/applications
 *
 * ### Creating an application
 * **Example:** Single-page app
 * ```typescript
 * const spa = yield* Auth0.Client("Web", {
 *   appType: "spa",
 *   callbacks: ["https://app.example.com/callback"],
 *   allowedLogoutUrls: ["https://app.example.com"],
 *   webOrigins: ["https://app.example.com"],
 * });
 * ```
 *
 * **Example:** Regular web app with refresh token rotation
 * ```typescript
 * const web = yield* Auth0.Client("Dashboard", {
 *   appType: "regular_web",
 *   callbacks: ["https://dashboard.example.com/auth/callback"],
 *   grantTypes: ["authorization_code", "refresh_token"],
 *   refreshToken: {
 *     rotation_type: "rotating",
 *     expiration_type: "expiring",
 *     token_lifetime: 2_592_000,
 *   },
 * });
 * ```
 *
 * ### Machine to Machine applications
 * A `non_interactive` application gets tokens for an API with the
 * client-credentials grant once a ClientGrant authorizes it.
 *
 * **Example:** A service that calls your API
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Api", {
 *   scopes: [{ value: "read:orders" }],
 * });
 * const worker = yield* Auth0.Client("Worker", {
 *   appType: "non_interactive",
 *   grantTypes: ["client_credentials"],
 * });
 * yield* Auth0.ClientGrant("WorkerReadsOrders", {
 *   clientId: worker.clientId,
 *   audience: api.identifier,
 *   scope: ["read:orders"],
 * });
 * ```
 *
 * ### An API that calls another API for its user
 * The client of an API (`appType: "resource_server"`) can exchange the
 * access token a user sent it for a token for another API, keeping the
 * user's identity (On-Behalf-Of token exchange). It takes no `grantTypes`.
 *
 * **Example:** On-Behalf-Of token exchange
 * ```typescript
 * const orders = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }],
 * });
 * const ordersClient = yield* Auth0.Client("OrdersClient", {
 *   appType: "resource_server",
 *   resourceServerIdentifier: orders.identifier,
 *   tokenExchange: { allow_any_profile_of_type: ["on_behalf_of_token_exchange"] },
 * });
 * ```
 *
 * ### Metadata
 * **Example:** Metadata an Action reads
 * ```typescript
 * const app = yield* Auth0.Client("Web", {
 *   appType: "spa",
 *   metadata: { tier: "internal" },
 * });
 * ```
 *
 * ### Looking up an existing application
 * `Client.lookup` references an application Alchemy doesn't manage. It is
 * read during plan and deploy, never changed or deleted.
 *
 * **Example:** Reference an application by client ID
 * ```typescript
 * const legacy = Auth0.Client.lookup({ clientId: "q2n0ql8JQE7jkfboQT34nDLwDVfIJTBU" });
 * ```
 *
 * @resource
 * @product Applications
 */
export const Client = Resource<Client>("Auth0.Client");

type ObservedClient = auth0.GetClientResponseContent | auth0.Client;

/**
 * The settings the props write, in the Management API's field names. Every
 * one is valid both on create and on update.
 */
type ClientSettings = Partial<
  Pick<
    auth0.CreateClientRequest,
    | "name"
    | "description"
    | "app_type"
    | "callbacks"
    | "allowed_logout_urls"
    | "web_origins"
    | "allowed_origins"
    | "grant_types"
    | "token_endpoint_auth_method"
    | "is_first_party"
    | "oidc_conformant"
    | "cross_origin_authentication"
    | "initiate_login_uri"
    | "logo_uri"
    | "jwt_configuration"
    | "refresh_token"
    | "organization_usage"
    | "organization_require_behavior"
    | "mobile"
    | "native_social_login"
    | "addons"
    | "token_exchange"
  >
>;

const PAGE_SIZE = 100;

const toAttrs = (
  client: ObservedClient,
  domain: string,
  outOfSync: string[] = [],
): ClientAttributes => ({
  outOfSync,
  clientId: client.client_id!,
  clientSecret: toRedacted(client.client_secret),
  name: client.name ?? "",
  appType: client.app_type,
  grantTypes: [...(client.grant_types ?? [])],
  callbacks: [...(client.callbacks ?? [])],
  metadata: userMetadata(client.client_metadata),
  tokenExchange: client.token_exchange,
  domain,
});

/** The settings the props manage (props left out are left as they are). */
const desiredSettings = (news: ClientProps, name: string): ClientSettings => {
  const settings: ClientSettings = { name };
  const set = <K extends keyof ClientSettings>(key: K, value: ClientSettings[K] | undefined) => {
    if (value !== undefined) settings[key] = value;
  };
  set("description", news.description);
  set("app_type", news.appType);
  set("callbacks", news.callbacks);
  set("allowed_logout_urls", news.allowedLogoutUrls);
  set("web_origins", news.webOrigins);
  set("allowed_origins", news.allowedOrigins);
  set("grant_types", news.grantTypes);
  set("token_endpoint_auth_method", news.tokenEndpointAuthMethod);
  set("is_first_party", news.isFirstParty);
  set("oidc_conformant", news.oidcConformant);
  set("cross_origin_authentication", news.crossOriginAuthentication);
  set("initiate_login_uri", news.initiateLoginUri);
  set("logo_uri", news.logoUri);
  set("jwt_configuration", news.jwtConfiguration);
  set("refresh_token", news.refreshToken);
  set("organization_usage", news.organizationUsage);
  set("organization_require_behavior", news.organizationRequireBehavior);
  set("mobile", news.mobile);
  set("native_social_login", news.nativeSocialLogin);
  set("addons", news.addons);
  set("token_exchange", news.tokenExchange);
  return settings;
};

/**
 * Settings a prop used to manage and no longer sets are cleared: removing
 * `callbacks` from the props removes the callbacks, and removing
 * `tokenExchange` turns token exchange off.
 */
const clearedSettings = (news: ClientProps, olds: ClientProps | undefined): ClientSettings => {
  const cleared: ClientSettings = {};
  if (olds === undefined) return cleared;
  if (olds.description !== undefined && news.description === undefined) cleared.description = "";
  const lists = [
    ["callbacks", "callbacks"],
    ["allowedLogoutUrls", "allowed_logout_urls"],
    ["webOrigins", "web_origins"],
    ["allowedOrigins", "allowed_origins"],
  ] as const;
  for (const [prop, field] of lists) {
    if (olds[prop] !== undefined && news[prop] === undefined) cleared[field] = [];
  }
  if (olds.tokenExchange !== undefined && news.tokenExchange === undefined) {
    cleared.token_exchange = { allow_any_profile_of_type: [] };
  }
  return cleared;
};

/** The fields of `desired` whose observed value differs. */
const changedSettings = (observed: ObservedClient, desired: ClientSettings): ClientSettings =>
  Object.fromEntries(
    Object.entries(desired).filter(
      ([key, value]) => !sameValue((observed as Record<string, unknown>)[key], value),
    ),
  ) as ClientSettings;

const getById = (clientId: string) =>
  auth0.getClient({ id: clientId }).pipe(Effect.catchTag("ClientNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of clients, so the
// items are `Client`s (the operation's response type also admits the
// envelope shapes, which hides the item type).
const listClients = auth0.getClients.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((clients) => Array.from(clients) as auth0.Client[]),
);

/** The application this resource created, found by its markers (state lost after create). */
const findByMarkers = Effect.fn(function* (id: string) {
  for (const client of yield* listClients) {
    if (client.client_id !== undefined && (yield* hasOwnMarkers(id, client.client_metadata))) {
      return client;
    }
  }
  return undefined;
});

/**
 * An application this stack didn't create, found by the name the props set
 * explicitly (a new tenant's "Default App"), for `--adopt` to take over.
 * Names aren't unique in Auth0: several matches adopt none.
 */
const findForeignByName = Effect.fn(function* (name: string) {
  const tenant = yield* currentTenant;
  const matches = (yield* listClients).filter(
    (client) =>
      client.client_id !== undefined &&
      client.name === name &&
      client.global !== true &&
      client.client_id !== tenant.clientId &&
      client.external_metadata_type !== "cimd",
  );
  if (matches.length > 1) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to adopt an Auth0 client named ${JSON.stringify(name)}: ${matches.length} applications have that name (${matches.map((client) => client.client_id).join(", ")}). Rename or delete all but one, then deploy again.`,
    });
  }
  return matches[0];
});

const observe = Effect.fn(function* (id: string, clientId: string | undefined) {
  if (clientId !== undefined) {
    const byId = yield* getById(clientId);
    if (byId !== undefined) return byId;
  }
  return yield* findByMarkers(id);
});

const refuseProtected = Effect.fn(function* (client: ObservedClient) {
  const tenant = yield* currentTenant;
  if (client.global === true || client.client_id === tenant.clientId) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to change Auth0 client ${client.client_id}: it is ${
        client.global === true
          ? 'the global "All Applications" client'
          : "the application this deploy authenticates as"
      }.`,
    });
  }
});

export const ClientProvider = () =>
  Provider.succeed(Client, {
    stables: ["clientId", "domain"],

    diff: Effect.fn(function* ({ news, olds }) {
      // Compared even while another prop is unknown at plan time. An API's
      // identifier is unknown then only when that API is created or
      // replaced, so the application must be replaced too.
      if (olds === undefined || isExpr(news)) return undefined;
      const { resourceServerIdentifier } = news as InputProps<ClientProps>;
      if (
        !isResolved(resourceServerIdentifier) ||
        (resourceServerIdentifier ?? undefined) !== (olds.resourceServerIdentifier ?? undefined)
      ) {
        // The replacement carries the old application's markers, so
        // reconcile would find the old one and take it: delete it first.
        return { action: "replace", deleteFirst: true } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ clientId }) {
      const client = yield* getById(clientId);
      if (client === undefined) return undefined;
      return toAttrs(client, (yield* currentTenant).domain);
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const client =
        (yield* observe(id, output?.clientId)) ??
        // Only before this stack holds one: once it does, a missing
        // application is recreated, never swapped for another by name.
        (output === undefined && typeof olds?.name === "string"
          ? yield* findForeignByName(olds.name)
          : undefined);
      if (client === undefined) return undefined;
      const declared = desiredSettings(olds ?? {}, client.name ?? "");
      const attrs = toAttrs(
        client,
        (yield* currentTenant).domain,
        Object.keys(changedSettings(client, declared)).sort(),
      );
      return (yield* hasOwnMarkers(id, client.client_metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const tenant = yield* currentTenant;
      return (yield* listClients)
        .filter(
          (client) =>
            client.client_id !== undefined &&
            client.global !== true &&
            client.client_id !== tenant.clientId &&
            // Registered from a metadata document: `Auth0.CimdClient` lists them.
            client.external_metadata_type !== "cimd" &&
            isAlchemyManaged(client.client_metadata),
        )
        .map((client) => toAttrs(client, tenant.domain));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const tenant = yield* currentTenant;
      const name = news.name ?? (yield* createPhysicalName({ id }));
      const metadata = yield* desiredMetadata(id, news.metadata);
      const desired = { ...clearedSettings(news, olds), ...desiredSettings(news, name) };

      // Observe: by the client ID in state, else by this resource's markers.
      let client: ObservedClient | undefined = yield* observe(id, output?.clientId);

      // Ensure: create with every setting at once.
      if (client === undefined) {
        client = yield* auth0.createClient({
          ...desired,
          name,
          client_metadata: metadata,
          ...(news.resourceServerIdentifier !== undefined
            ? { resource_server_identifier: news.resourceServerIdentifier }
            : {}),
        });
      } else {
        yield* refuseProtected(client);
        // Auth0 cannot move an application to another API: never pass the
        // one being replaced off as its replacement.
        const held = client.resource_server_identifier;
        if (held !== undefined && held !== news.resourceServerIdentifier) {
          return yield* new ProtectedAuth0Object({
            message: `Auth0 client ${client.client_id} belongs to the API ${String(held)}, not ${news.resourceServerIdentifier ?? "none"}, and Auth0 cannot change it: delete it, then deploy again.`,
          });
        }
      }

      // Sync: PATCH only the settings and metadata keys that differ from
      // what Auth0 holds.
      const changed = changedSettings(client, desired);
      const metadataChange = metadataPatch(client.client_metadata, metadata);
      if (Object.keys(changed).length > 0 || metadataChange !== undefined) {
        const secret = client.client_secret;
        client = yield* auth0.updateClient({
          id: client.client_id!,
          ...changed,
          ...(metadataChange !== undefined ? { client_metadata: metadataChange } : {}),
        });
        // The update answers with the secret only when the caller may read
        // it; keep the one observed before.
        if (client.client_secret === undefined) client = { ...client, client_secret: secret };
      }
      return toAttrs(client, tenant.domain);
    }),

    delete: Effect.fn(function* ({ output }) {
      const client = yield* getById(output.clientId);
      if (client === undefined) return;
      yield* refuseProtected(client);
      // Auth0 answers 204 for a client that is already gone.
      yield* auth0.deleteClient({ id: output.clientId });
    }),
  });
