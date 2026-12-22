import * as Surrealdb from "@alchemy.run/surrealdb";
import { organization } from "@alchemy.run/surrealdb/Credentials";
import { expect } from "@alchemy.run/test";
import * as cloud from "@distilled.cloud/surrealdb-cloud";
import { Stage } from "alchemy/Stage";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Surreal } from "surrealdb";

/**
 * `Test.make` options every SurrealDB suite shares: one test at a time across
 * the files, because each creates clusters in one organization.
 */
export const options = {
  providers: Surrealdb.providers(),
  limit: { label: "surrealdb:clusters", permits: 1 },
};

/** Changes sent to the SurrealDB Cloud API, as `METHOD path`, by {@link recordedOptions}. */
export const cloudWrites: Array<string> = [];

const recordingFetch: typeof globalThis.fetch = Object.assign(
  (...[input, init]: Parameters<typeof globalThis.fetch>) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.hostname === "api.surrealdb.com" && method !== "GET") {
      cloudWrites.push(`${method} ${url.pathname}`);
    }
    return globalThis.fetch(input, init);
  },
  { preconnect: globalThis.fetch.preconnect },
);

/** {@link options}, noting every change sent to the Cloud API. Requests still go through. */
export const recordedOptions = {
  ...options,
  providers: Layer.fresh(Surrealdb.providers()).pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, recordingFetch)),
  ),
};

/** A per-stage name for resources with an explicit `name`. */
export const pinned = (suffix: string) =>
  Effect.map(Stage, (stage) =>
    `alchemy-${stage}-${suffix}`.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
  );

export class ClientFailed extends Data.TaggedError("ClientFailed")<{ readonly message: string }> {}

type Scope = { cluster: Surrealdb.ClusterRef; namespace: string; database: string };

/** Query a database with SurrealDB's own SDK, over HTTPS unless `url` is a WebSocket's. */
const run = <T extends unknown[]>(
  { cluster, namespace, database }: Scope,
  authentication: string | { username: string; password: string },
  sql: string,
  url = `https://${cluster.hostname}/rpc`,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new Surreal()),
    (client) =>
      Effect.tryPromise({
        try: async () => {
          await client.connect(url, {
            namespace,
            database,
            authentication:
              typeof authentication === "string"
                ? authentication
                : { namespace, database, ...authentication },
          });
          return await client.query(sql).collect<T>();
        },
        catch: (cause) => new ClientFailed({ message: String(cause) }),
      }),
    // Not awaited: Earth takes half a minute to answer a WebSocket's close.
    (client) => Effect.sync(() => void client.close()),
  );

/** Query a database out-of-band, as the cluster's owner. */
export const asOwner = <T extends unknown[]>(scope: Scope, sql: string) =>
  cloud
    .getClusterAuth({ orgID: scope.cluster.organization, clusterID: scope.cluster.clusterId })
    .pipe(Effect.flatMap(({ token }) => run<T>(scope, Redacted.value(token), sql)));

/** Query a database signed in as one of its users. */
export const asUser = <T extends unknown[]>(
  user: Pick<Surrealdb.UserAttributes, "cluster" | "namespace" | "database" | "name" | "password">,
  sql: string,
  url?: string,
) => run<T>(user, { username: user.name, password: Redacted.value(user.password) }, sql, url);

/** Names of a namespace's databases. The session's own database is `main`, which Earth creates. */
export const databasesOf = (cluster: Surrealdb.ClusterRef, namespace: string) =>
  asOwner<[null, { databases: Record<string, string> }]>(
    { cluster, namespace: "main", database: "main" },
    `USE NS ${namespace}; INFO FOR NS;`,
  ).pipe(Effect.map(([, info]) => Object.keys(info.databases)));

export const findClusterByName = (name: string) =>
  Effect.gen(function* () {
    const orgID = yield* organization;
    return yield* cloud.listClusters.items({ orgID }).pipe(
      Stream.filter((cluster) => cluster.name.startsWith(name)),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );
  });

/** Create a cluster out-of-band, as someone other than the stack would. */
export const createForeignCluster = (name: string) =>
  Effect.gen(function* () {
    const orgID = yield* organization;
    const products = yield* cloud.listProducts.items({ orgID }).pipe(Stream.runCollect);
    const product = products.find(({ components }) =>
      components.some(({ type }) => type === "cloudflare_surrealdb"),
    );
    const cluster = yield* cloud.createCluster({
      orgID,
      name,
      product_id: product!.id,
      region: "cloudflare-eu",
      cloudflare: {
        capabilities: {
          allow_scripting: false,
          allow_guests: true,
          allowed_experimental: [],
          denied_experimental: [],
          allowed_arbitrary_query: [],
          denied_arbitrary_query: [],
          allowed_rpc_methods: ["*"],
          denied_rpc_methods: [],
          allowed_http_endpoints: ["*"],
          denied_http_endpoints: [],
          allowed_networks: [],
          denied_networks: [],
          allowed_functions: ["*"],
          denied_functions: [],
        },
      },
    });
    return yield* cloud.getCluster({ orgID, clusterID: cluster.id }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: ({ state }) => state === "ready",
        times: 30,
      }),
    );
  });

/** Delete a cluster made by {@link createForeignCluster}, left by this run or an earlier one. */
export const deleteForeignCluster = (name: string) =>
  Effect.gen(function* () {
    const orgID = yield* organization;
    const cluster = yield* findClusterByName(name);
    if (cluster?.name !== name) return;
    yield* cloud.deleteCluster({ orgID, clusterID: cluster.id }).pipe(
      Effect.retry({
        while: (error) => error._tag === "InvalidClusterState",
        schedule: Schedule.spaced("1 second"),
        times: 30,
      }),
    );
    yield* expectClusterGone({ organization: orgID, clusterId: cluster.id });
  });

export const expectClusterGone = ({
  organization: orgID,
  clusterId: clusterID,
}: Pick<Surrealdb.ClusterRef, "organization" | "clusterId">) =>
  Effect.gen(function* () {
    const exists = yield* cloud.getCluster({ orgID, clusterID }).pipe(
      Effect.as(true),
      Effect.catchTag("NotFound", () => Effect.succeed(false)),
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (e) => !e, times: 30 }),
    );
    expect(exists).toBe(false);
  });
