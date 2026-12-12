import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { ownedConnectionIds } from "./internal/Scim.ts";
import { currentTenant } from "./internal/Tenant.ts";
import { isAlchemyManaged } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** One attribute mapping: an Auth0 user field and the SCIM attribute it reads. */
export type ScimMapping = {
  /** The field of the Auth0 user, e.g. `email` or `app_metadata.department`. */
  auth0: string;
  /** The SCIM attribute, e.g. `emails[primary eq true].value`. */
  scim: string;
};

export interface ConnectionScimConfigurationProps {
  /**
   * ID of the enterprise connection (`samlp`, `oidc`, `okta`, `waad`, …)
   * to provision users into, e.g. a {@link Connection}'s `connectionId`.
   * Changing it replaces the configuration.
   */
  connectionId: string;
  /**
   * The SCIM attribute that identifies a user across updates.
   * @default "externalId"
   */
  userIdAttribute?: string;
  /**
   * How SCIM attributes map onto Auth0 user fields. The list replaces the
   * mapping as a whole. When it is left out, Auth0's default mapping for
   * the strategy is used (and restored when an earlier deploy set one).
   */
  mapping?: ScimMapping[];
}

export interface ConnectionScimConfigurationAttributes {
  /** ID of the connection. */
  connectionId: string;
  /** Name of the connection. */
  connectionName: string;
  /** Strategy of the connection. */
  strategy: string;
  /** Name of the tenant. */
  tenantName: string;
  /**
   * The SCIM endpoint the identity provider calls:
   * `https://<tenant domain>/scim/v2/connections/<connection id>`.
   */
  endpoint: string;
  /** The SCIM attribute that identifies a user. */
  userIdAttribute: string;
  /** How SCIM attributes map onto Auth0 user fields. */
  mapping: ScimMapping[];
}

export type ConnectionScimConfiguration = Resource<
  "Auth0.ConnectionScimConfiguration",
  ConnectionScimConfigurationProps,
  ConnectionScimConfigurationAttributes,
  never,
  Providers
>;

/**
 * Inbound SCIM provisioning on an enterprise connection: the customer's
 * identity provider (Okta, Entra ID, …) creates, updates and deactivates
 * the connection's users by calling the SCIM `endpoint` with a
 * {@link ConnectionScimToken}.
 *
 * The user ID attribute and the mapping update in place; changing the
 * connection replaces the configuration. The configuration belongs to its
 * connection: `alchemy nuke` lists it only on connections Alchemy created,
 * and it is deleted with them.
 *
 * @see https://auth0.com/docs/authenticate/protocols/scim
 *
 * ### Enabling SCIM on a connection
 * **Example:** Okta Workforce provisioning
 * ```typescript
 * const oktaClientSecret = yield* Config.Redacted("OKTA_CLIENT_SECRET");
 * const okta = yield* Auth0.Connection("AcmeOkta", {
 *   strategy: "okta",
 *   options: {
 *     domain: "acme.okta.com",
 *     client_id: "…",
 *     client_secret: oktaClientSecret,
 *   },
 * });
 * const scim = yield* Auth0.ConnectionScimConfiguration("AcmeScim", {
 *   connectionId: okta.connectionId,
 * });
 * ```
 *
 * **Example:** A custom attribute mapping
 * ```typescript
 * yield* Auth0.ConnectionScimConfiguration("AcmeScim", {
 *   connectionId: okta.connectionId,
 *   userIdAttribute: "externalId",
 *   mapping: [
 *     { auth0: "email", scim: "emails[primary eq true].value" },
 *     { auth0: "app_metadata.department", scim: "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User.department" },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Enterprise Connections
 */
export const ConnectionScimConfiguration = Resource<ConnectionScimConfiguration>(
  "Auth0.ConnectionScimConfiguration",
);

type ObservedConfiguration =
  | auth0.GetScimConfigurationResponseContent
  | auth0.CreateScimConfigurationResponseContent
  | auth0.UpdateScimConfigurationResponseContent
  | auth0.ScimConfiguration;

const PAGE_SIZE = 50;

const mappingOf = (mapping: ReadonlyArray<auth0.ScimMappingItem> | undefined): ScimMapping[] =>
  (mapping ?? []).map((item) => ({ auth0: item.auth0 ?? "", scim: item.scim ?? "" }));

const toAttrs = (
  configuration: ObservedConfiguration,
  domain: string,
): ConnectionScimConfigurationAttributes => ({
  connectionId: configuration.connection_id,
  connectionName: configuration.connection_name,
  strategy: configuration.strategy,
  tenantName: configuration.tenant_name,
  endpoint: `https://${domain}/scim/v2/connections/${configuration.connection_id}`,
  userIdAttribute: configuration.user_id_attribute,
  mapping: mappingOf(configuration.mapping),
});

/** The connection's SCIM configuration; `undefined` when it has none. */
const getConfiguration = (connectionId: string) =>
  auth0
    .getScimConfiguration({ id: connectionId })
    .pipe(Effect.catchTag("ScimConfigurationNotFound", () => Effect.undefined));

export const ConnectionScimConfigurationProvider = () =>
  Provider.succeed(ConnectionScimConfiguration, {
    stables: ["connectionId", "tenantName", "endpoint"],
    // The configuration hangs off its connection: delete it first.
    nuke: { dependsOn: ["Auth0.Connection"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // A connection keeps its ID across updates: an unresolved ID is a new connection.
      if (!isResolved(news.connectionId) || news.connectionId !== olds.connectionId) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const connectionId = output?.connectionId ?? olds?.connectionId;
      if (connectionId === undefined) return undefined;
      const configuration = yield* getConfiguration(connectionId).pipe(
        Effect.catchTag("ConnectionNotFound", () => Effect.undefined),
      );
      if (configuration === undefined) return undefined;
      const { domain } = yield* currentTenant;
      const attrs = toAttrs(configuration, domain);
      if (output !== undefined) return attrs;
      // Found without state: ours only when its connection is.
      const connection = yield* auth0
        .getConnection({ id: connectionId })
        .pipe(Effect.catchTag("ConnectionNotFound", () => Effect.undefined));
      return isAlchemyManaged(connection?.metadata) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const owned = yield* ownedConnectionIds;
      if (owned.size === 0) return [];
      const { domain } = yield* currentTenant;
      const configurations = yield* auth0.getConnectionsScimConfigurations
        .items({ take: PAGE_SIZE })
        .pipe(Stream.runCollect);
      return (Array.from(configurations) as auth0.ScimConfiguration[])
        .filter((configuration) => owned.has(configuration.connection_id))
        .map((configuration) => toAttrs(configuration, domain));
    }),

    reconcile: Effect.fn(function* ({ news, olds }) {
      const { connectionId } = news;
      const { domain } = yield* currentTenant;

      // Observe.
      let configuration: ObservedConfiguration | undefined = yield* getConfiguration(connectionId);

      // Ensure: a concurrent create answers 409, observe the winner.
      if (configuration === undefined) {
        configuration = yield* auth0
          .postScimConfiguration({
            id: connectionId,
            ...(news.userIdAttribute !== undefined
              ? { user_id_attribute: news.userIdAttribute }
              : {}),
            ...(news.mapping !== undefined ? { mapping: news.mapping } : {}),
          })
          .pipe(
            Effect.catchTag("Conflict", (conflict) =>
              getConfiguration(connectionId).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
      }

      // Sync: PATCH takes the ID attribute and the mapping together.
      const mapping =
        news.mapping ??
        (olds?.mapping !== undefined
          ? mappingOf((yield* auth0.getDefaultMapping({ id: connectionId })).mapping)
          : undefined);
      const userIdAttribute = news.userIdAttribute ?? configuration.user_id_attribute;
      const observedMapping = mappingOf(configuration.mapping);
      if (
        userIdAttribute !== configuration.user_id_attribute ||
        (mapping !== undefined && !deepEqual(observedMapping, mappingOf(mapping)))
      ) {
        configuration = yield* auth0.patchScimConfiguration({
          id: connectionId,
          user_id_attribute: userIdAttribute,
          mapping: mapping ?? observedMapping,
        });
      }
      return toAttrs(configuration, domain);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 when the configuration is already gone, and 404
      // `inexistent_connection` when its connection is.
      yield* auth0
        .deleteScimConfiguration({ id: output.connectionId })
        .pipe(Effect.catchTag("ConnectionNotFound", () => Effect.void));
    }),
  });
