import * as machines from "@distilled.cloud/fly-io/machines";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import { resolveOrgSlug } from "../Environment.ts";
import { matchesAlchemyPhysicalName } from "../Metadata.ts";
import type { Postgres } from "../Postgres.ts";
import type { Providers } from "../Providers.ts";

export const DEFAULT_POSTGRES_DATABASE = "fly-db";

export const isLiveCluster = <T extends { id?: string; status?: string }>(
  cluster: T | undefined,
): cluster is T =>
  cluster !== undefined && (cluster.id ?? "").length > 0 && cluster.status !== "deleted";

/**
 * A Postgres cluster reference: either a resolved {@link Postgres} resource or
 * an Effect producing one (so `yield* Postgres(...)` and `Postgres(...)` both
 * type-check).
 */
export type PostgresClusterRef = Postgres | Effect.Effect<Postgres, never, Providers>;

/** Resolve a `cluster` Effect ref during stack evaluation (no-op at runtime). */
export const resolveClusterProps = <T extends { cluster: PostgresClusterRef }>(
  props: T | Effect.Effect<T, never, Providers>,
): Effect.Effect<T, never, Providers> =>
  Effect.gen(function* () {
    const resolved = Effect.isEffect(props) ? yield* props : props;
    if (globalThis.__ALCHEMY_RUNTIME__) return resolved;
    const cluster = Effect.isEffect(resolved.cluster)
      ? // TypeScript cannot narrow PostgresClusterRef via Effect.isEffect inside a generic helper.
        yield* resolved.cluster as Effect.Effect<Postgres, never, Providers>
      : resolved.cluster;
    return { ...resolved, cluster };
  });

/** Extract `clusterId` from a resolved {@link Postgres} resource value. */
export const clusterIdOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  // Runtime duck-type check on resolved Resource attributes without using `"prop" in x`.
  const id = (value as { clusterId?: unknown }).clusterId;
  return typeof id === "string" && id.length > 0 ? id : undefined;
};

/** Build a verified-TLS Postgres connection URI from a `/v1/postgres` endpoint and user credentials. */
export const buildPostgresUri = (
  endpoint: machines.PostgresEndpoint | undefined,
  credentials: machines.PostgresUserCredentials | undefined,
  database: string = DEFAULT_POSTGRES_DATABASE,
): string | undefined => {
  const host = endpoint?.host;
  const username = credentials?.username;
  const password = reveal(credentials?.password);
  if (
    host === undefined ||
    host.length === 0 ||
    username === undefined ||
    username.length === 0 ||
    password === undefined ||
    password.length === 0
  ) {
    return undefined;
  }
  const port = endpoint?.port ?? 5432;
  return `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}?sslmode=require`;
};

/** Fetch a live Managed Postgres cluster by ID, returning `undefined` when missing or deleted. */
export const getLiveCluster = (clusterId: string) =>
  machines.getPostgres({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) => (isLiveCluster(res.data) ? res.data : undefined)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** List ready Alchemy-owned Managed Postgres cluster IDs in the current org. */
export const listOwnedClusterIds = () =>
  Effect.gen(function* () {
    const orgSlug = yield* resolveOrgSlug();
    const res = yield* machines
      .listPostgres({ org_slug: orgSlug })
      .pipe(
        Effect.catchTag("NotFound", () =>
          Effect.succeed({ data: [] as machines.PostgresClusterSummary[] }),
        ),
      );
    return (res.data ?? []).flatMap((cluster) =>
      isLiveCluster(cluster) &&
      cluster.status === "ready" &&
      cluster.id !== undefined &&
      matchesAlchemyPhysicalName(cluster.name)
        ? [cluster.id]
        : [],
    );
  });
