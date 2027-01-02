import * as machines from "@distilled.cloud/fly-io/machines";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  buildPostgresUri,
  clusterIdOf,
  getLiveCluster,
  listOwnedClusterIds,
  resolveClusterProps,
  type PostgresClusterRef,
} from "./internal/PostgresSubresource.ts";
import { createFlyVolumeName, matchesAlchemyPhysicalName } from "./Metadata.ts";
import {
  DEFAULT_POSTGRES_DATABASE,
  DEFAULT_POSTGRES_USER,
  PostgresCredentialsMissing,
} from "./Postgres.ts";
import type { Providers } from "./Providers.ts";

const SYSTEM_USERS = new Set([DEFAULT_POSTGRES_USER, "postgres"]);

export type PostgresUserRole = machines.CreatePostgresUserRequestRole;

export interface PostgresUserProps {
  /**
   * Parent {@link Postgres} cluster. Changing it replaces the user.
   */
  cluster: PostgresClusterRef;
  /**
   * Postgres username inside the cluster. If omitted, a unique username is
   * generated from the stack, stage, and logical ID. Cannot be Fly's built-in
   * `fly-user` or `postgres`. Changing it replaces the user.
   */
  username?: string;
  /**
   * Role granted to the user (`schema_admin`, `writer`, or `reader`).
   * Updated in place via `PATCH /v1/postgres/{id}/users/{username}`.
   */
  role: PostgresUserRole;
  /**
   * Database name used when building `connectionUri` and
   * `pooledConnectionUri`. Updated in place.
   *
   * @default "fly-db"
   */
  database?: string;
}

export type PostgresUser = Resource<
  "Fly.PostgresUser",
  PostgresUserProps,
  {
    /** Parent Managed Postgres cluster id. */
    clusterId: string;
    /** Postgres username. */
    username: string;
    /** Observed user role (`schema_admin`, `writer`, `reader`). */
    role: string;
    /** Database name embedded in the connection URIs. */
    database: string;
    /** Redacted user password returned by Fly. Empty on `list`. */
    password: Redacted.Redacted<string>;
    /** Redacted direct (non-PgBouncer) Postgres URI for this user. */
    connectionUri: Redacted.Redacted<string>;
    /** Redacted pooled PgBouncer Postgres URI for this user. */
    pooledConnectionUri: Redacted.Redacted<string>;
  },
  never,
  Providers,
  PostgresUserLookup
>;

/**
 * Props for {@link PostgresUser.lookup}: find a user inside a Managed
 * Postgres cluster this stack doesn't manage.
 */
export interface PostgresUserLookup {
  /** Parent Managed Postgres cluster id. */
  clusterId: string;
  /** Postgres username. */
  username: string;
  /**
   * Database name embedded in the derived connection URIs.
   *
   * @default "fly-db"
   */
  database?: string;
}

export class PostgresSystemUserError extends Data.TaggedError("Fly.PostgresSystemUserError")<{
  clusterId: string;
  username: string;
}> {
  override get message() {
    return `Refusing to manage or delete Fly Managed Postgres built-in user '${this.username}' on cluster '${this.clusterId}'.`;
  }
}

const PostgresUserResource = Resource<PostgresUser>("Fly.PostgresUser");

/**
 * A Postgres user and role inside a Fly {@link Postgres} Managed Postgres
 * cluster.
 *
 * Fly's built-in `fly-user` and `postgres` accounts are protected and cannot
 * be managed or deleted by this resource. Passwords and derived connection
 * URIs are stored as `Redacted<string>`.
 *
 * ### Create a scoped user
 * **Example:** Read-only user
 * ```typescript
 * const db = yield* Fly.Postgres("Cluster", { region: "iad", plan: "dev-256" });
 * const reader = yield* Fly.PostgresUser("AnalyticsReader", {
 *   cluster: db,
 *   username: "analytics_reader",
 *   role: "reader",
 * });
 * ```
 *
 * :::caution[Changing `cluster` or `username` replaces the user]
 * A new user is created with a new generated password, and the old user is
 * deleted.
 * :::
 *
 * ### Change a user's role in place
 * Updating `role` changes the user's permissions in place without replacing
 * the user or rotating its password.
 *
 * **Example:** Promote reader to writer
 * ```typescript
 * const db = yield* Fly.Postgres("Cluster", { region: "iad", plan: "dev-256" });
 * const user = yield* Fly.PostgresUser("AnalyticsReader", {
 *   cluster: db,
 *   username: "analytics_reader",
 *   role: "writer",
 * });
 * ```
 *
 * ### Look up an existing user
 * **Example:** Reference an existing user
 * ```typescript
 * const existing = Fly.PostgresUser.lookup({
 *   clusterId: "pg-cluster-id",
 *   username: "analytics_reader",
 * });
 * ```
 *
 * @resource
 * @product Postgres
 */
export const PostgresUser: typeof PostgresUserResource = Object.assign(
  (id: string, props: PostgresUserProps | Effect.Effect<PostgresUserProps, never, Providers>) =>
    PostgresUserResource(id, resolveClusterProps(props)),
  PostgresUserResource,
);

const assertNotSystemUser = (clusterId: string, username: string) =>
  SYSTEM_USERS.has(username)
    ? Effect.fail(new PostgresSystemUserError({ clusterId, username }))
    : Effect.void;

const resolveUsername = (id: string, username: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (username !== undefined) return username;
    if (existing !== undefined) return existing;
    return yield* createFlyVolumeName(id);
  });

const listUsers = (clusterId: string) =>
  machines.listPostgresUsers({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) => res.data ?? []),
    Effect.catchTag(["NotFound", "Gone"], () => Effect.succeed([] as machines.PostgresUser[])),
  );

const getUserByName = (clusterId: string, username: string) =>
  listUsers(clusterId).pipe(Effect.map((rows) => rows.find((row) => row.username === username)));

const getUserCredentials = (clusterId: string, username: string) =>
  machines
    .postgresUsersCredentials({
      postgres_cluster_id: clusterId,
      username,
    })
    .pipe(
      Effect.map((res) => res.data),
      Effect.catchTag(["NotFound", "BadRequest", "Gone"], () => Effect.undefined),
    );

const redact = (value: string | undefined): Redacted.Redacted<string> => Redacted.make(value ?? "");

const hydrateUserAttrs = Effect.fn(function* (
  clusterId: string,
  user: machines.PostgresUser,
  database: string,
  requireCredentials = false,
) {
  const username = user.username ?? "";
  const [cluster, credentials] = yield* Effect.all(
    [getLiveCluster(clusterId), getUserCredentials(clusterId, username)],
    { concurrency: 2 },
  );
  const password = reveal(credentials?.password);
  if (requireCredentials && (password === undefined || password.length === 0)) {
    return yield* new PostgresCredentialsMissing({ clusterId });
  }
  const direct = buildPostgresUri(cluster?.endpoints?.primary?.direct, credentials, database);
  const pooled = buildPostgresUri(cluster?.endpoints?.primary?.pooler, credentials, database);
  return {
    clusterId,
    username,
    role: user.role ?? "",
    database,
    password: redact(password),
    connectionUri: redact(direct),
    pooledConnectionUri: redact(pooled),
  } satisfies PostgresUser["Attributes"];
});

export const PostgresUserProvider = () =>
  Provider.succeed(PostgresUser, {
    stables: ["clusterId", "username"],
    nuke: { dependsOn: ["Fly.Postgres"] },

    diff: Effect.fn(function* ({ news, output }) {
      if (
        news === undefined ||
        output === undefined ||
        Output.isExpr(news) ||
        Config.isConfig(news)
      ) {
        return undefined;
      }
      // TypeScript cannot narrow Input<PostgresUserProps> to per-field Inputs after Output.isExpr / Config.isConfig.
      const fields = news as { [K in keyof PostgresUserProps]?: Input<PostgresUserProps[K]> };
      if (fields.cluster !== undefined && !isResolved(fields.cluster)) {
        return { action: "replace" as const };
      }
      const nextCluster = fields.cluster !== undefined ? clusterIdOf(fields.cluster) : undefined;
      if (nextCluster !== undefined && nextCluster !== output.clusterId) {
        return { action: "replace" as const };
      }
      const nextUsername =
        fields.username !== undefined && isResolved(fields.username) ? fields.username : undefined;
      if (nextUsername !== undefined && nextUsername !== output.username) {
        return { action: "replace" as const };
      }
      const nextRole =
        fields.role !== undefined && isResolved(fields.role) ? fields.role : undefined;
      if (nextRole !== undefined && nextRole !== output.role) {
        return { action: "update" as const };
      }
      const nextDatabase =
        fields.database === undefined
          ? DEFAULT_POSTGRES_DATABASE
          : isResolved(fields.database)
            ? fields.database
            : undefined;
      if (nextDatabase !== undefined && nextDatabase !== output.database) {
        return { action: "update" as const };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ clusterId, username, database }) {
      const found = yield* getUserByName(clusterId, username);
      if (found?.username === undefined) return undefined;
      return yield* hydrateUserAttrs(clusterId, found, database ?? DEFAULT_POSTGRES_DATABASE);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const clusterId =
        output?.clusterId ?? (olds !== undefined ? clusterIdOf(olds.cluster) : undefined);
      if (clusterId === undefined) return undefined;
      const username = yield* resolveUsername(id, olds?.username, output?.username);
      yield* assertNotSystemUser(clusterId, username);
      const database = olds?.database ?? output?.database ?? DEFAULT_POSTGRES_DATABASE;
      const found = yield* getUserByName(clusterId, username);
      if (found?.username === undefined) return undefined;
      const attrs = yield* hydrateUserAttrs(clusterId, found, database);
      if (output !== undefined) return attrs;
      if (previous?.clusterId === clusterId && previous.username === username) return attrs;
      return matchesAlchemyPhysicalName(username) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const clusterIds = yield* listOwnedClusterIds();
      const rows = yield* Effect.forEach(
        clusterIds,
        (clusterId) =>
          listUsers(clusterId).pipe(
            Effect.map((users) =>
              users.flatMap((user) =>
                user.username !== undefined &&
                !SYSTEM_USERS.has(user.username) &&
                matchesAlchemyPhysicalName(user.username)
                  ? [
                      {
                        clusterId,
                        username: user.username,
                        role: user.role ?? "",
                        database: DEFAULT_POSTGRES_DATABASE,
                        password: Redacted.make(""),
                        connectionUri: Redacted.make(""),
                        pooledConnectionUri: Redacted.make(""),
                      } satisfies PostgresUser["Attributes"],
                    ]
                  : [],
              ),
            ),
          ),
        { concurrency: 4 },
      );
      return rows.flat();
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as PostgresUserProps);
      const clusterId = clusterIdOf(props.cluster) ?? output?.clusterId;
      if (clusterId === undefined) {
        return yield* Effect.die("PostgresUser requires a resolved Fly.Postgres cluster");
      }
      const username = yield* resolveUsername(id, props.username, output?.username);
      const database = props.database ?? DEFAULT_POSTGRES_DATABASE;
      yield* assertNotSystemUser(clusterId, username);

      let current = yield* getUserByName(clusterId, username);
      if (
        (output === undefined || output.clusterId !== clusterId || output.username !== username) &&
        current !== undefined &&
        !matchesAlchemyPhysicalName(username)
      ) {
        return yield* new OwnedBySomeoneElse({
          resourceType: "Fly.PostgresUser",
          logicalId: id,
          physicalName: `${clusterId}/${username}`,
          message: `Fly Postgres user '${username}' on cluster '${clusterId}' already exists. Re-run with --adopt to take it over.`,
        });
      }

      if (current === undefined) {
        const created = yield* machines.createPostgresUser({
          postgres_cluster_id: clusterId,
          username,
          role: props.role,
        });
        current = created.data ?? { username, role: props.role };
      }

      const resolvedUser = current.username ?? username;
      if (current.role !== props.role) {
        yield* machines.updatePostgresUserRole({
          postgres_cluster_id: clusterId,
          username: resolvedUser,
          role: props.role,
        });
        current = { ...current, username: resolvedUser, role: props.role };
      }

      return yield* hydrateUserAttrs(clusterId, current, database, true);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.clusterId.length === 0 || output.username.length === 0) return;
      yield* assertNotSystemUser(output.clusterId, output.username);
      yield* machines
        .deletePostgresUser({
          postgres_cluster_id: output.clusterId,
          username: output.username,
        })
        .pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.void));
    }),
  });
