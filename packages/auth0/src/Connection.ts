import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import { isExpr } from "alchemy/Output";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { ProtectedAuth0Object } from "./internal/Tenant.ts";
import { desiredMetadata, hasOwnMarkers, isAlchemyManaged, userMetadata } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * The identity provider a connection uses: `auth0` (a database of users
 * Auth0 stores), a social provider (`google-oauth2`, `github`, `apple`…), an
 * enterprise one (`samlp`, `oidc`, `okta`, `waad`, `google-apps`…) or
 * passwordless (`email`, `sms`).
 */
export type ConnectionStrategy = auth0.ConnectionIdentityProviderEnum | (string & {});

/**
 * Strategy-specific settings, as the Management API takes them: password
 * policy and validation for `auth0`, client ID and secret for social and
 * OIDC connections, sign-in endpoint and certificates for `samlp`.
 */
export type ConnectionOptions = auth0.ConnectionPropertiesOptions;

export interface ConnectionProps {
  /**
   * Name of the connection, unique in the tenant. Letters, digits and `-`
   * only, at most 128 characters (110 for enterprise strategies such as
   * `oidc` and `samlp`), starting and ending with a letter or digit.
   * Changing it replaces the connection.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * The identity provider: `auth0` (database), a social provider such as
   * `google-oauth2`, an enterprise one such as `samlp` or `oidc`, or
   * passwordless (`email`, `sms`). Changing it replaces the connection.
   */
  strategy: ConnectionStrategy;
  /** Name shown on the login page's button for the connection. */
  displayName?: string;
  /**
   * Strategy-specific settings. Only the keys given here are managed: Auth0
   * fills in defaults for the others, and they are kept on update. A key an
   * earlier deploy set and the props no longer do is removed. A secret, such
   * as an enterprise connection's `client_secret`, may be `Redacted`: it is
   * revealed only in the request to Auth0.
   */
  options?: ConnectionOptions;
  /**
   * Realms (for example email domains) the connection serves. Auth0
   * defaults them to the connection's name.
   */
  realms?: string[];
  /**
   * Whether third-party applications may use the connection (a domain-level
   * connection).
   * @default false
   */
  isDomainConnection?: boolean;
  /**
   * Whether the login page shows a button for the connection. When `false`,
   * it is reachable through home realm discovery only.
   */
  showAsButton?: boolean;
  /**
   * Client IDs of the applications that may log in with the connection, e.g.
   * a {@link Client}'s `clientId`. The list replaces the connection's
   * enabled applications as a whole: an application removed here is
   * disabled. When it is left out, the applications other stacks enable
   * are left as they are: only those an earlier deploy of this one listed
   * are disabled.
   */
  enabledClients?: string[];
  /**
   * Your own metadata, readable by Actions. Auth0 allows 10 keys per
   * connection and Alchemy uses 3 (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`), so 7 are left. Values are at most 255 characters. A key
   * removed here is removed from the connection.
   */
  metadata?: Record<string, string>;
}

export interface ConnectionAttributes {
  /** ID of the connection (`con_…`). */
  connectionId: string;
  /** Name of the connection. */
  name: string;
  /** The identity provider. */
  strategy: string;
  /** Name shown on the login page's button. */
  displayName: string | undefined;
  /** Realms the connection serves. */
  realms: string[];
  /**
   * Client IDs of the applications that may log in with the connection,
   * sorted. When the props list none, only those this stack enabled, so
   * that another stack's application is not drift.
   */
  enabledClients: string[];
  /** Your own metadata, without Alchemy's markers. */
  metadata: Record<string, string>;
  /**
   * The settings the props declare that Auth0 no longer holds, by Management
   * API field name (e.g. `options` after a dashboard edit); empty after a
   * deploy. Drift compares attributes, so this makes it see every declared
   * setting, including those no other attribute holds. Only names, so state
   * holds no secret.
   */
  outOfSync: string[];
}

/** Props for {@link Connection.lookup}: find a connection this stack doesn't manage. */
export type ConnectionLookup =
  | {
      /** The connection's ID (`con_…`). */
      connectionId: string;
    }
  | {
      /** The connection's name (exact match). */
      name: string;
    };

/**
 * What a binding attaches to a connection: applications to enable on it.
 * A binding that creates users in a connection (`Auth0.CreateUser`) enables
 * its host's Management API application, because Auth0 creates a user only
 * through an application the connection is enabled for.
 */
export interface ConnectionBinding {
  enabledClients?: string[];
}

export type Connection = Resource<
  "Auth0.Connection",
  ConnectionProps,
  ConnectionAttributes,
  ConnectionBinding,
  Providers,
  ConnectionLookup
>;

/**
 * An Auth0 connection: a source of users. A database of users Auth0 stores
 * (`auth0`), a social provider (Google, GitHub, Apple…), an enterprise
 * identity provider (SAML, OIDC, Okta, Microsoft Entra ID) or passwordless
 * login (email, SMS). Applications log in through the connections enabled
 * for them.
 *
 * Changing `name` or `strategy` replaces the connection; every other setting
 * updates in place. `options` is merged into the options Auth0 holds, so
 * the defaults Auth0 fills in are kept.
 *
 * Alchemy marks the connections it creates with three `metadata` keys
 * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`); a connection without
 * them is never listed, adopted without `--adopt`, or deleted by nuke. That
 * covers the tenant's default `Username-Password-Authentication` and
 * `google-oauth2` connections: one your stack took over with `--adopt` is
 * the stack's, and destroying the stack deletes it with its users.
 *
 * @see https://auth0.com/docs/authenticate/identity-providers
 *
 * ### Creating a connection
 * **Example:** Database connection for a single-page app
 * ```typescript
 * const web = yield* Auth0.Client("Web", {
 *   appType: "spa",
 *   callbacks: ["https://app.example.com/callback"],
 * });
 * const users = yield* Auth0.Connection("Users", {
 *   strategy: "auth0",
 *   displayName: "Email and password",
 *   enabledClients: [web.clientId],
 * });
 * ```
 *
 * **Example:** Database connection with a password policy
 * ```typescript
 * const users = yield* Auth0.Connection("Users", {
 *   strategy: "auth0",
 *   options: {
 *     passwordPolicy: "good",
 *     password_complexity_options: { min_length: 12 },
 *     brute_force_protection: true,
 *   },
 * });
 * ```
 *
 * ### Social and enterprise connections
 * **Example:** GitHub login
 * ```typescript
 * const github = yield* Auth0.Connection("GitHub", {
 *   strategy: "github",
 *   options: {
 *     client_id: "Iv1.0123456789abcdef",
 *     client_secret: githubClientSecret,
 *     scope: ["read:user", "user:email"],
 *   },
 *   enabledClients: [web.clientId],
 * });
 * ```
 *
 * **Example:** OpenID Connect identity provider
 * ```typescript
 * const corporate = yield* Auth0.Connection("Corporate", {
 *   strategy: "oidc",
 *   displayName: "Acme SSO",
 *   options: {
 *     type: "back_channel",
 *     discovery_url: "https://sso.acme.com/.well-known/openid-configuration",
 *     client_id: "alchemy-app",
 *     client_secret: oidcClientSecret,
 *   },
 *   showAsButton: true,
 * });
 * ```
 *
 * ### Metadata
 * **Example:** Metadata an Action reads
 * ```typescript
 * const users = yield* Auth0.Connection("Users", {
 *   strategy: "auth0",
 *   metadata: { region: "eu" },
 * });
 * ```
 *
 * ### Looking up an existing connection
 * `Connection.lookup` references a connection Alchemy doesn't manage. It is
 * read during plan and deploy, never changed or deleted.
 *
 * **Example:** Enable the default database connection for an organization
 * ```typescript
 * const database = Auth0.Connection.lookup({ name: "Username-Password-Authentication" });
 * const acme = yield* Auth0.Organization("Acme", {
 *   enabledConnections: [{ connectionId: database.connectionId }],
 * });
 * ```
 *
 * @resource
 * @product Authentication
 */
export const Connection = Resource<Connection>("Auth0.Connection");

type ObservedConnection =
  | auth0.GetConnectionResponseContent
  | auth0.CreateConnectionResponseContent
  | auth0.UpdateConnectionResponseContent
  | auth0.ConnectionForList;

/** Connections a tenant starts with: never changed or deleted. */
const PROTECTED_CONNECTION_NAMES = new Set(["Username-Password-Authentication", "google-oauth2"]);

const PAGE_SIZE = 100;

/** Generated connection names fit the shortest limit, enterprise strategies' 110. */
const MAX_GENERATED_NAME_LENGTH = 110;

/** Auth0 caps a PATCH of a connection's enabled clients at 50 items. */
const ENABLED_CLIENTS_BATCH = 50;

/**
 * A connection name is `^[a-zA-Z0-9](-?[a-zA-Z0-9])*$`: no `-` at either
 * end and none doubled. A generated physical name can break both rules (a
 * `_` in a stage becomes `-`), so it is normalized.
 */
const toConnectionName = (name: string): string => name.replace(/-+/g, "-").replace(/^-+|-+$/g, "");

const toAttrs = (
  connection: ObservedConnection,
  enabledClients: string[],
  outOfSync: string[] = [],
): ConnectionAttributes => ({
  outOfSync,
  connectionId: connection.id!,
  name: connection.name ?? "",
  strategy: connection.strategy ?? "",
  displayName: connection.display_name,
  realms: [...(connection.realms ?? [])],
  enabledClients: [...enabledClients].sort(),
  metadata: userMetadata(connection.metadata),
});

/** Get a connection by its ID; `undefined` when missing. */
const getById = (connectionId: string) =>
  auth0
    .getConnection({ id: connectionId })
    .pipe(Effect.catchTag("ConnectionNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of connections.
const listConnections = (filter: Pick<auth0.GetConnectionsRequest, "name">) =>
  auth0.getConnections.items({ ...filter, per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((connections) => Array.from(connections) as auth0.ConnectionForList[]),
  );

/** The connection with exactly this name. */
const findByName = Effect.fn(function* (name: string) {
  const connections = yield* listConnections({ name });
  return connections.find((connection) => connection.id !== undefined && connection.name === name);
});

/** Client IDs of the applications the connection is enabled for. */
const observeEnabledClients = (connectionId: string) =>
  auth0.getConnectionClients.items({ id: connectionId, take: 50 }).pipe(
    Stream.runCollect,
    Effect.map((clients) => Array.from(clients, (client) => client.client_id)),
  );

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: ConnectionProps | undefined) {
  // Enterprise strategies cap names at 110 characters (`POST /connections`
  // answers 400 "\"Connection Name\" length must be less than or equal to
  // 110 characters long" for `oidc`, observed 2026-12-11): generated names
  // fit every strategy.
  const physicalName = toConnectionName(
    yield* createPhysicalName({ id, maxLength: MAX_GENERATED_NAME_LENGTH }),
  );
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return typeof props?.name === "string" ? props.name : physicalName;
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (connectionId: string | undefined, name: string) {
  if (connectionId !== undefined) {
    const byId = yield* getById(connectionId);
    if (byId !== undefined) return byId as ObservedConnection;
  }
  return (yield* findByName(name)) as ObservedConnection | undefined;
});

/**
 * A connection found by its name only is another one when it lacks this
 * resource's markers and isn't the one in state (an adopted one): repairing
 * it would take it over, and a destroy delete it with its users.
 */
const isAnother = Effect.fn(function* (
  id: string,
  connection: ObservedConnection,
  output: { readonly connectionId: string } | undefined,
) {
  return connection.id !== output?.connectionId && !(yield* hasOwnMarkers(id, connection.metadata));
});

/**
 * Refuses to change a tenant's default connection, unless this stack holds
 * it: it carries this resource's markers (Google sign-in on your own OAuth
 * client keeps the name `google-oauth2`), or `--adopt` just took it over
 * (`adoptedId`).
 */
const refuseProtected = Effect.fn(function* (
  connection: ObservedConnection,
  ownId?: string,
  adoptedId?: string,
) {
  if (ownId !== undefined && (yield* hasOwnMarkers(ownId, connection.metadata))) return;
  if (adoptedId !== undefined && connection.id === adoptedId) return;
  if (connection.name !== undefined && PROTECTED_CONNECTION_NAMES.has(connection.name)) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to change or delete Auth0 connection ${connection.id} (${connection.name}): it is one of the tenant's default connections.`,
    });
  }
});

/**
 * The enabled clients the connection must have, or `undefined` when the
 * props leave them alone.
 */
const desiredEnabledClients = (news: ConnectionProps): string[] | undefined =>
  news.enabledClients !== undefined ? [...new Set(news.enabledClients)] : undefined;

/**
 * The enabled applications to record. With no list in the props, other
 * stacks enable their own on a shared connection: only those this stack
 * enabled (`managed`) are recorded.
 */
const recordedClients = (
  props: ConnectionProps | undefined,
  managed: Iterable<string>,
  observed: string[],
): string[] => {
  if (props?.enabledClients !== undefined) return observed;
  const ours = new Set(managed);
  return observed.filter((clientId) => ours.has(clientId));
};

/**
 * The applications bindings enable (`bound`), and those of bindings being
 * removed (`unbound`, minus any a remaining binding still enables).
 */
const boundClients = (bindings: ReadonlyArray<ResourceBinding<ConnectionBinding>>) => {
  const removed = (binding: ResourceBinding<ConnectionBinding>) =>
    (binding as { action?: string }).action === "delete";
  const bound = new Set(
    bindings.filter((b) => !removed(b)).flatMap((b) => b.data?.enabledClients ?? []),
  );
  const unbound = new Set(
    bindings
      .filter(removed)
      .flatMap((b) => b.data?.enabledClients ?? [])
      .filter((clientId) => !bound.has(clientId)),
  );
  return { bound, unbound };
};

/**
 * Options as Auth0 takes them: `Redacted` values anywhere in them revealed
 * (the request body would otherwise carry `"<redacted>"`).
 */
const revealOptions = (value: unknown): unknown => {
  if (Redacted.isRedacted(value)) return Redacted.value(value);
  if (Array.isArray(value)) return value.map(revealOptions);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, revealOptions(item)]),
    );
  }
  return value;
};

/**
 * The options to PATCH, or `undefined` when Auth0 already holds them. A
 * PATCH replaces the whole `options` object, so the body is the observed
 * options with the managed keys applied: keys an earlier deploy set and the
 * props no longer do are dropped, the props' keys are set.
 */
const optionsUpdate = (
  observed: { readonly [key: string]: unknown } | undefined,
  news: ConnectionOptions | undefined,
  olds: ConnectionOptions | undefined,
): Record<string, unknown> | undefined => {
  const desired = revealOptions(news ?? {}) as Record<string, unknown>;
  const dropped = Object.keys(olds ?? {}).filter(
    (key) => !(key in desired) && observed?.[key] !== undefined,
  );
  const changed = Object.entries(desired).some(
    ([key, value]) => !sameValue(observed?.[key], value),
  );
  if (!changed && dropped.length === 0) return undefined;
  const merged: Record<string, unknown> = { ...observed };
  for (const key of dropped) delete merged[key];
  return { ...merged, ...desired };
};

/** The observed metadata's string entries, Alchemy's markers included. */
const stringMetadata = (metadata: auth0.ConnectionsMetadata | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

/**
 * The metadata to PATCH, or `undefined` when Auth0 already holds it: the
 * whole desired map, with the keys to remove sent as `null` (a connection
 * PATCH accepts `null` metadata values and drops those keys, observed
 * 2026-12-11), so the result is the same whether Auth0 merges or replaces.
 */
const metadataUpdate = (
  observed: auth0.ConnectionsMetadata | undefined,
  desired: Record<string, string>,
): auth0.ConnectionsMetadata | undefined => {
  const current = stringMetadata(observed);
  const removed = Object.keys(current).filter((key) => !(key in desired));
  const changed = Object.entries(desired).some(([key, value]) => current[key] !== value);
  if (!changed && removed.length === 0) return undefined;
  return { ...desired, ...Object.fromEntries(removed.map((key) => [key, null])) };
};

/** The declared settings Auth0 no longer holds. */
const outOfSyncSettings = (
  connection: ObservedConnection,
  olds: ConnectionProps | undefined,
): string[] => {
  const settings = {
    display_name: olds?.displayName === undefined || connection.display_name === olds.displayName,
    is_domain_connection:
      olds?.isDomainConnection === undefined ||
      (connection.is_domain_connection ?? false) === olds.isDomainConnection,
    options: optionsUpdate(connection.options, olds?.options, undefined) === undefined,
    realms: olds?.realms === undefined || sameValue(connection.realms, olds.realms),
    show_as_button:
      olds?.showAsButton === undefined || connection.show_as_button === olds.showAsButton,
  };
  return Object.entries(settings)
    .filter(([, held]) => !held)
    .map(([name]) => name);
};

/** Waits until a deleted connection reads as missing (Auth0 deletes connections asynchronously). */
const waitUntilGone = (connectionId: string) =>
  getById(connectionId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (connection) => connection === undefined,
      times: 10,
    }),
    // A replacement created under the same name would find this one and take it.
    Effect.flatMap((connection) =>
      connection === undefined
        ? Effect.void
        : new ProtectedAuth0Object({
            message: `Auth0 is still deleting connection ${connectionId}: run the command again in a minute.`,
          }),
    ),
  );

export const ConnectionProvider = () =>
  Provider.succeed(Connection, {
    stables: ["connectionId", "name", "strategy"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      // Strategy and name are compared even while another prop (a new
      // application's ID) is unknown at plan time.
      if (olds === undefined || isExpr(news)) return undefined;
      const props = news as InputProps<ConnectionProps>;
      // Name and strategy are set on create only.
      const current = output?.name ?? olds.name;
      if (isResolved(props.strategy) && props.strategy !== olds.strategy) {
        // Reconcile finds a connection by its name, so under the same name
        // the replacement would take the old one: delete it first.
        return { action: "replace", deleteFirst: props.name === current } as const;
      }
      const renamed =
        isResolved(props.name) &&
        (props.name !== undefined
          ? props.name !== current
          : // Back to the generated name from an explicit one.
            olds.name !== undefined);
      if (renamed) return { action: "replace" } as const;
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const connection =
        "connectionId" in props
          ? yield* getById(props.connectionId)
          : yield* findByName(props.name);
      if (connection === undefined || connection.id === undefined) return undefined;
      return toAttrs(connection, yield* observeEnabledClients(connection.id));
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const name = yield* identityOf(id, olds);
      const connection = yield* observe(output?.connectionId, output?.name ?? name);
      if (connection === undefined) return undefined;
      // Ours is gone, and another connection has its name.
      if (output !== undefined && (yield* isAnother(id, connection, output))) return undefined;
      const attrs = toAttrs(
        connection,
        recordedClients(
          olds,
          output?.enabledClients ?? [],
          yield* observeEnabledClients(connection.id!),
        ),
        outOfSyncSettings(connection, olds),
      );
      return (yield* hasOwnMarkers(id, connection.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      // `enabledClients` is left empty: nuke only needs the ID to delete.
      return (yield* listConnections({}))
        .filter(
          (connection) =>
            connection.id !== undefined &&
            !PROTECTED_CONNECTION_NAMES.has(connection.name ?? "") &&
            isAlchemyManaged(connection.metadata),
        )
        .map((connection) => toAttrs(connection, []));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output, bindings }) {
      const name = yield* identityOf(id, news);
      const metadata = yield* desiredMetadata(id, news.metadata);
      const fromProps = desiredEnabledClients(news);
      const { bound, unbound } = boundClients(bindings ?? []);
      // Clients an earlier deploy listed and the props no longer do are
      // disabled; those other stacks enable are left alone.
      for (const clientId of olds?.enabledClients ?? []) {
        if (!bound.has(clientId) && !(fromProps ?? []).includes(clientId)) unbound.add(clientId);
      }

      // Observe: by the ID in state, else by the name.
      let connection: ObservedConnection | undefined = yield* observe(output?.connectionId, name);
      let observedClients: string[] | undefined;

      // Ensure: create with every setting at once. Names are unique in the
      // tenant: a concurrent create answers 409, observe the winner.
      if (connection === undefined) {
        const created = yield* auth0
          .createConnection({
            name,
            strategy: news.strategy,
            ...(news.displayName !== undefined ? { display_name: news.displayName } : {}),
            ...(news.options !== undefined
              ? { options: revealOptions(news.options) as ConnectionOptions }
              : {}),
            ...(news.realms !== undefined ? { realms: news.realms } : {}),
            ...(news.isDomainConnection !== undefined
              ? { is_domain_connection: news.isDomainConnection }
              : {}),
            ...(news.showAsButton !== undefined ? { show_as_button: news.showAsButton } : {}),
            metadata,
          })
          .pipe(
            Effect.map((made) => ({ connection: made as ObservedConnection, fresh: true })),
            Effect.catchTag("Conflict", (conflict) =>
              findByName(name).pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({ connection: found as ObservedConnection, fresh: false }),
                ),
              ),
            ),
            // A 409 with no connection of that name: Auth0 is still deleting
            // one (a replacement under the same name). Wait for it.
            Effect.retry({
              while: (error) => error._tag === "Conflict",
              schedule: Schedule.spaced("3 seconds"),
              times: 15,
            }),
          );
        connection = created.connection;
        // A connection this call created is enabled for no application yet.
        if (created.fresh) observedClients = [];
      } else {
        // `olds` is absent only when `--adopt` took the connection over.
        yield* refuseProtected(
          connection,
          id,
          olds === undefined ? output?.connectionId : undefined,
        );
      }
      const connectionId = connection.id!;
      // Never pass another connection off as this one (a create that lost a
      // race to a connection of the same name).
      if (observedClients === undefined && (yield* isAnother(id, connection, output))) {
        return yield* new ProtectedAuth0Object({
          message: `Refusing to take over Auth0 connection ${connectionId} (${name}): this stack did not create it. Delete or rename it, then deploy again.`,
        });
      }
      // Auth0 cannot change a connection's strategy: never pass the one
      // being replaced off as its replacement.
      if (connection.strategy !== undefined && connection.strategy !== news.strategy) {
        return yield* new ProtectedAuth0Object({
          message: `Auth0 connection ${connectionId} (${name}) has the strategy ${connection.strategy}, not ${news.strategy}, and Auth0 cannot change it: delete it, then deploy again.`,
        });
      }

      // Sync settings: PATCH only what differs from what Auth0 holds.
      const update: Omit<auth0.UpdateConnectionRequest, "id"> = {};
      if (news.displayName !== undefined && connection.display_name !== news.displayName) {
        update.display_name = news.displayName;
      }
      if (news.realms !== undefined && !sameValue(connection.realms, news.realms)) {
        update.realms = news.realms;
      }
      if (
        news.isDomainConnection !== undefined &&
        (connection.is_domain_connection ?? false) !== news.isDomainConnection
      ) {
        update.is_domain_connection = news.isDomainConnection;
      }
      if (news.showAsButton !== undefined && connection.show_as_button !== news.showAsButton) {
        update.show_as_button = news.showAsButton;
      }
      const options = optionsUpdate(connection.options, news.options, olds?.options);
      if (options !== undefined) update.options = options as auth0.UpdateConnectionOptions;
      const metadataChange = metadataUpdate(connection.metadata, metadata);
      if (metadataChange !== undefined) update.metadata = metadataChange;
      if (Object.keys(update).length > 0) {
        connection = yield* auth0.updateConnection({ id: connectionId, ...update });
      }

      // Sync enabled applications: enable the missing ones, disable the
      // extra ones, on this connection only.
      observedClients ??= yield* observeEnabledClients(connectionId);
      // The props' list plus the bindings' applications; with no list in the
      // props, the bindings' applications are added to (and those of removed
      // bindings taken from) what Auth0 holds.
      const wantClients =
        fromProps !== undefined
          ? [...new Set([...fromProps, ...bound])]
          : bound.size > 0 || unbound.size > 0
            ? [
                ...new Set([
                  ...observedClients.filter((clientId) => !unbound.has(clientId)),
                  ...bound,
                ]),
              ]
            : undefined;
      let enabledClients = observedClients;
      if (wantClients !== undefined) {
        const have = new Set(observedClients);
        const want = new Set(wantClients);
        const changes: auth0.UpdateEnabledClientConnectionsRequestContentItem[] = [
          ...wantClients
            .filter((clientId) => !have.has(clientId))
            .map((clientId) => ({ client_id: clientId, status: true })),
          ...observedClients
            .filter((clientId) => !want.has(clientId))
            .map((clientId) => ({ client_id: clientId, status: false })),
        ];
        for (let i = 0; i < changes.length; i += ENABLED_CLIENTS_BATCH) {
          yield* auth0.patchClients({
            id: connectionId,
            body: changes.slice(i, i + ENABLED_CLIENTS_BATCH),
          });
        }
        enabledClients = wantClients;
      }
      return toAttrs(connection, recordedClients(news, bound, enabledClients));
    }),

    delete: Effect.fn(function* ({ id, output }) {
      const connection = yield* getById(output.connectionId);
      if (connection === undefined) return;
      // A default connection this stack never stamped (an adoption that
      // failed before its first change) is left to the tenant.
      if (
        PROTECTED_CONNECTION_NAMES.has(connection.name ?? "") &&
        !(yield* hasOwnMarkers(id, connection.metadata))
      ) {
        return;
      }
      // Auth0 answers 204 for a connection that is already gone, and 202
      // while it deletes the connection's users in the background.
      yield* auth0.deleteConnection({ id: output.connectionId });
      yield* waitUntilGone(output.connectionId);
    }),
  });
