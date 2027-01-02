import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isAlchemyManaged } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** One attribute mapping: where a directory user's field goes in the Auth0 profile. */
export interface DirectoryAttributeMapping {
  /** Field of the Auth0 user profile, e.g. `email` or `app_metadata.external_id`. */
  auth0: string;
  /** Field of the directory's user, e.g. `primaryEmail` or `name.givenName`. */
  idp: string;
}

/** Which directory groups are synchronized: every group, none, or the ones listed. */
export type DirectoryGroupSync = auth0.SynchronizeGroupsEnum;

export interface ConnectionDirectoryProvisioningProps {
  /**
   * ID of the connection (`con_…`), e.g. a {@link Connection}'s
   * `connectionId`. Only Google Workspace connections (`google-apps`) with
   * the `api_enable_users` option (and `api_enable_groups` to synchronize
   * groups) support directory provisioning. Changing it replaces the
   * resource.
   */
  connection: string;
  /**
   * How directory user fields map onto Auth0 profile fields. The list
   * replaces the mapping as a whole. When it is left out, Auth0's default
   * mapping is used.
   */
  mapping?: DirectoryAttributeMapping[];
  /**
   * Whether Auth0 synchronizes the directory periodically. Needs the
   * connection's Google Workspace administrator setup to be complete
   * (Auth0 answers `DirectorySetupIncomplete` otherwise).
   * @default false
   */
  synchronizeAutomatically?: boolean;
  /**
   * Which groups are synchronized: `all`, `off`, or `selected` (the ones in
   * `synchronizedGroups`). Needs the connection's `api_enable_groups`
   * option.
   * @default "off"
   */
  synchronizeGroups?: DirectoryGroupSync;
  /**
   * IDs of the Google Workspace groups to synchronize when
   * `synchronizeGroups` is `selected`. The list replaces the synchronized
   * groups as a whole. When it is left out, they are left as they are
   * (unless an earlier deploy set them, then they are cleared).
   */
  synchronizedGroups?: string[];
}

export interface ConnectionDirectoryProvisioningAttributes {
  /** ID of the connection. */
  connectionId: string;
  /** Name of the connection. */
  connectionName: string;
  /** Strategy of the connection (`google-apps`). */
  strategy: string;
  /** The attribute mapping. */
  mapping: DirectoryAttributeMapping[];
  /** Whether Auth0 synchronizes the directory periodically. */
  synchronizeAutomatically: boolean;
  /** Which groups are synchronized. */
  synchronizeGroups: string;
  /**
   * IDs of the synchronized groups, sorted, or `undefined` when the stack
   * doesn't manage them.
   */
  synchronizedGroups: string[] | undefined;
}

export type ConnectionDirectoryProvisioning = Resource<
  "Auth0.ConnectionDirectoryProvisioning",
  ConnectionDirectoryProvisioningProps,
  ConnectionDirectoryProvisioningAttributes,
  never,
  Providers
>;

/**
 * Inbound directory provisioning for a Google Workspace connection: Auth0
 * reads the workspace's users (and optionally groups) from the Google
 * Directory API and creates, updates and blocks the matching Auth0 users,
 * on demand or periodically.
 *
 * The connection must be a `google-apps` {@link Connection} with the
 * `api_enable_users` option (`api_enable_groups` to synchronize groups).
 * Automatic synchronization also needs the workspace administrator to have
 * completed the connection's setup. Changing `connection` replaces the
 * resource; every other setting updates in place. Destroying it turns
 * directory provisioning off for the connection.
 *
 * @see https://auth0.com/docs/authenticate/identity-providers/enterprise-identity-providers/google-apps/inbound-directory-provisioning
 *
 * ### Provisioning users from Google Workspace
 * **Example:** Users with a custom mapping and selected groups
 * ```typescript
 * const workspace = yield* Auth0.Connection("Workspace", {
 *   strategy: "google-apps",
 *   options: {
 *     domain: "example.com",
 *     tenant_domain: "example.com",
 *     client_id: googleClientId,
 *     client_secret: googleClientSecret,
 *     api_enable_users: true,
 *     api_enable_groups: true,
 *   },
 * });
 * yield* Auth0.ConnectionDirectoryProvisioning("WorkspaceDirectory", {
 *   connection: workspace.connectionId,
 *   synchronizeAutomatically: true,
 *   mapping: [
 *     { idp: "id", auth0: "app_metadata.external_id" },
 *     { idp: "primaryEmail", auth0: "email" },
 *     { idp: "name.fullName", auth0: "name" },
 *   ],
 *   synchronizeGroups: "selected",
 *   synchronizedGroups: ["03abc123def456"],
 * });
 * ```
 *
 * @resource
 * @product Authentication
 */
export const ConnectionDirectoryProvisioning = Resource<ConnectionDirectoryProvisioning>(
  "Auth0.ConnectionDirectoryProvisioning",
);

type ObservedProvisioning =
  | auth0.DirectoryProvisioning
  | auth0.GetDirectoryProvisioningResponseContent
  | auth0.CreateDirectoryProvisioningResponseContent
  | auth0.UpdateDirectoryProvisioningResponseContent;

const PAGE_SIZE = 50;

const toMapping = (
  mapping: ReadonlyArray<auth0.DirectoryProvisioningMappingItem>,
): DirectoryAttributeMapping[] => mapping.map(({ auth0: to, idp }) => ({ auth0: to, idp }));

const mappingKey = (item: DirectoryAttributeMapping) => `${item.idp}\n${item.auth0}`;

/** Whether two mappings hold the same pairs, in any order. */
const sameMapping = (
  a: ReadonlyArray<DirectoryAttributeMapping>,
  b: ReadonlyArray<DirectoryAttributeMapping>,
): boolean => {
  const left = new Set(a.map(mappingKey));
  const right = new Set(b.map(mappingKey));
  return left.size === right.size && [...left].every((key) => right.has(key));
};

const toAttrs = (
  provisioning: ObservedProvisioning,
  groups: string[] | undefined,
): ConnectionDirectoryProvisioningAttributes => ({
  connectionId: provisioning.connection_id,
  connectionName: provisioning.connection_name,
  strategy: provisioning.strategy,
  mapping: toMapping(provisioning.mapping),
  synchronizeAutomatically: provisioning.synchronize_automatically,
  synchronizeGroups: provisioning.synchronize_groups ?? "off",
  synchronizedGroups: groups === undefined ? undefined : [...groups].sort(),
});

/** The connection's directory provisioning; `undefined` when it has none (or is gone). */
const observe = (connectionId: string) =>
  auth0
    .getDirectoryProvisioning({ id: connectionId })
    .pipe(
      Effect.catchTag(["DirectoryProvisioningNotFound", "ConnectionNotFound"], () =>
        Effect.succeed(undefined as ObservedProvisioning | undefined),
      ),
    );

/** IDs of the groups the connection synchronizes. */
const observeGroups = (connectionId: string) =>
  auth0.getSynchronizedGroups.items({ id: connectionId, take: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((groups) => Array.from(groups, (group) => (group as { id: string }).id)),
  );

/**
 * The groups to synchronize, or `undefined` when the props leave them
 * alone. Groups an earlier deploy set and the props no longer do are
 * cleared.
 */
const desiredGroups = (
  news: ConnectionDirectoryProvisioningProps,
  olds: ConnectionDirectoryProvisioningProps | undefined,
): string[] | undefined =>
  news.synchronizedGroups !== undefined
    ? [...new Set(news.synchronizedGroups)]
    : olds?.synchronizedGroups !== undefined
      ? []
      : undefined;

export const ConnectionDirectoryProvisioningProvider = () =>
  Provider.succeed(ConnectionDirectoryProvisioning, {
    stables: ["connectionId", "strategy"],
    // Provisioning belongs to its connection: turn it off before the
    // connection is deleted.
    nuke: { dependsOn: ["Auth0.Connection"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // A connection has at most one provisioning configuration.
      if (news.connection !== olds.connection) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const connectionId = output?.connectionId ?? olds?.connection;
      if (connectionId === undefined) return undefined;
      const provisioning = yield* observe(connectionId);
      if (provisioning === undefined) return undefined;
      const groups =
        output?.synchronizedGroups !== undefined ? yield* observeGroups(connectionId) : undefined;
      const attrs = toAttrs(provisioning, groups);
      // The configuration carries no marker: it is the stack's when its
      // state says so. Found without state, it was configured elsewhere.
      return output !== undefined ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      // Only the provisioning of connections Alchemy created (they carry
      // its markers); `synchronizedGroups` is left out, nuke needs the ID.
      const owned = new Set(
        Array.from(
          yield* Stream.runCollect(
            auth0.getConnections.items({ strategy: ["google-apps"], per_page: 100 }),
          ),
        )
          .map((connection) => connection as auth0.ConnectionForList)
          .filter((connection) => isAlchemyManaged(connection.metadata))
          .flatMap((connection) => (connection.id !== undefined ? [connection.id] : [])),
      );
      if (owned.size === 0) return [];
      const provisionings = yield* Stream.runCollect(
        auth0.getConnectionsDirectoryProvisionings.items({ take: PAGE_SIZE }),
      );
      return Array.from(provisionings)
        .map((provisioning) => provisioning as auth0.DirectoryProvisioning)
        .filter((provisioning) => owned.has(provisioning.connection_id))
        .map((provisioning) => toAttrs(provisioning, undefined));
    }),

    reconcile: Effect.fn(function* ({ news, olds }) {
      const connectionId = news.connection;
      const wantGroups = desiredGroups(news, olds);

      // Observe the connection's configuration.
      let provisioning = yield* observe(connectionId);

      // Ensure: create with the settings. A second create answers 409:
      // observe the winner and sync it below.
      if (provisioning === undefined) {
        provisioning = yield* auth0
          .postDirectoryProvisioning({
            id: connectionId,
            ...(news.mapping !== undefined ? { mapping: news.mapping } : {}),
            ...(news.synchronizeAutomatically !== undefined
              ? { synchronize_automatically: news.synchronizeAutomatically }
              : {}),
            ...(news.synchronizeGroups !== undefined
              ? { synchronize_groups: news.synchronizeGroups }
              : {}),
          })
          .pipe(
            Effect.map((created) => created as ObservedProvisioning),
            Effect.catchTag("DirectoryProvisioningAlreadyExists", (conflict) =>
              observe(connectionId).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
      }

      // Sync the settings: PATCH only what differs from what Auth0 holds.
      const update: Omit<auth0.PatchDirectoryProvisioningRequest, "id"> = {};
      if (
        news.mapping !== undefined &&
        !sameMapping(toMapping(provisioning.mapping), news.mapping)
      ) {
        update.mapping = news.mapping;
      }
      const autoSync = news.synchronizeAutomatically ?? false;
      if (provisioning.synchronize_automatically !== autoSync) {
        update.synchronize_automatically = autoSync;
      }
      const groupSync = news.synchronizeGroups ?? "off";
      if ((provisioning.synchronize_groups ?? "off") !== groupSync) {
        update.synchronize_groups = groupSync;
      }
      if (Object.keys(update).length > 0) {
        provisioning = yield* auth0.patchDirectoryProvisioning({ id: connectionId, ...update });
      }

      // Sync the synchronized groups against what Auth0 holds, only when
      // the props manage them (reading them needs `api_enable_groups`).
      let groups: string[] | undefined;
      if (wantGroups !== undefined) {
        const observed = yield* observeGroups(connectionId);
        const have = new Set(observed);
        if (have.size !== wantGroups.length || !wantGroups.every((group) => have.has(group))) {
          yield* auth0.putSynchronizedGroups({
            id: connectionId,
            groups: wantGroups.map((group) => ({ id: group })),
          });
        }
        groups = news.synchronizedGroups === undefined ? undefined : wantGroups;
      }
      return toAttrs(provisioning, groups);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 when the connection has no provisioning, and 404
      // when the connection itself is gone (provisioning went with it).
      yield* auth0
        .deleteDirectoryProvisioning({ id: output.connectionId })
        .pipe(Effect.catchTag("ConnectionNotFound", () => Effect.void));
    }),
  });
