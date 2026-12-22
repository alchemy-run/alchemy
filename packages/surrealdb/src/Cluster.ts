import * as cloud from "@distilled.cloud/surrealdb-cloud";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { organization } from "./Credentials.ts";
import { write } from "./internal/Cloud.ts";
import type { Providers } from "./Providers.ts";

/** The cluster failed or was disabled, and only its owner can resolve that. */
export class ClusterUnavailable extends Data.TaggedError("ClusterUnavailable")<{
  readonly message: string;
  readonly clusterId: string;
  readonly state: string;
}> {}

/** The cluster did not settle within the time this provider waits. */
export class ClusterPending extends Data.TaggedError("ClusterPending")<{
  readonly message: string;
  readonly clusterId: string;
  readonly state: string;
}> {}

/** The organization cannot create Earth clusters. */
export class EarthNotAvailable extends Data.TaggedError("EarthNotAvailable")<{
  readonly message: string;
}> {}

export interface ClusterProps {
  /**
   * Cluster name, unique within the organization. If omitted, a unique name
   * is generated from the stack, stage, and logical ID. Changing it renames
   * the cluster in place; its hostname stays the same.
   */
  name?: string;
  /**
   * Organization id. Defaults to the organization of the credentials.
   * Changing it replaces the cluster and deletes its data.
   */
  organization?: string;
  /**
   * Where the data resides. Changing it replaces the cluster and deletes its
   * data; removing it keeps the cluster where it is. SurrealDB also lists
   * `cloudflare-us`, but refuses to create a cluster there today.
   * @default "cloudflare-world"
   */
  region?: "cloudflare-world" | "cloudflare-eu" | (string & {});
  /**
   * Cloudflare location the cluster is placed near: `weur` or `eeur` inside
   * `cloudflare-eu`, and any location inside `cloudflare-world`. Changing it
   * replaces the cluster and deletes its data.
   */
  locationHint?: cloud.ClusterLocationHint;
  /**
   * The most cells, its unit of compute, the cluster may run at once: 1 to 100.
   * When omitted, the current limit is kept; a new cluster gets 100.
   */
  cells?: number;
  /**
   * Let connections that have not signed in run queries.
   * @default false
   */
  allowGuests?: boolean;
  /**
   * IP addresses and CIDR blocks that may (`allow`), or may not (`deny`),
   * connect. When omitted, every address may connect. A deploy that manages a
   * `Database` or a `User` connects too, so admit the machine it runs on.
   */
  network?: { allow?: string[]; deny?: string[] };
}

/** What another resource needs to reach a cluster. A `Cluster` satisfies it. */
export interface ClusterRef {
  /** Organization id. */
  organization: string;
  /** Cluster id. */
  clusterId: string;
  /** Hostname the cluster is served on. */
  hostname: string;
}

export interface ClusterAttributes extends ClusterRef {
  /** Cluster name. */
  name: string;
  /** WebSocket URL for SurrealDB clients (`wss://<hostname>/rpc`). */
  endpoint: string;
  /** HTTPS URL for SurrealDB clients (`https://<hostname>/rpc`), for hosts that keep no connection open. */
  httpEndpoint: string;
  /** Region slug. */
  region: string;
  /** Location hint the cluster was created with. */
  locationHint: string | undefined;
  /** The most cells the cluster may run at once. */
  cells: number | undefined;
}

/**
 * Props for {@link Cluster.lookup}: find a cluster this stack doesn't manage
 * by its name, in the credentials' organization.
 */
export interface ClusterLookup {
  /** Cluster name. */
  name: string;
}

export interface Cluster extends Resource<
  "Surrealdb.Cluster",
  ClusterProps,
  ClusterAttributes,
  never,
  Providers,
  ClusterLookup
> {}

/**
 * A SurrealDB Earth cluster: a serverless SurrealDB on SurrealDB Cloud. It
 * holds any number of namespaces and databases, and has no root password.
 * Create a {@link Database} on it and a {@link User} to sign in with.
 *
 * Creating, changing and deleting a cluster needs a SurrealDB login. A
 * personal access token can only read clusters; it can still deploy databases
 * and users on a cluster that exists.
 * @see https://surrealdb.com/docs/operate/instances/earth
 *
 * :::caution
 * Changing `region`, `locationHint` or `organization` replaces the cluster
 * and deletes every database on it.
 * :::
 *
 * ### Creating a Cluster
 * **Example:** A cluster near you
 * ```typescript
 * const cluster = yield* Surrealdb.Cluster("Cluster");
 * ```
 *
 * **Example:** A cluster whose data stays in the EU
 * ```typescript
 * const cluster = yield* Surrealdb.Cluster("Cluster", {
 *   region: "cloudflare-eu",
 *   locationHint: "weur",
 * });
 * ```
 *
 * ### Configuring a Cluster
 * **Example:** Limit the cells it may use
 * ```typescript
 * const cluster = yield* Surrealdb.Cluster("Cluster", { cells: 4 });
 * ```
 *
 * **Example:** Admit one network
 * ```typescript
 * const cluster = yield* Surrealdb.Cluster("Cluster", {
 *   network: { allow: ["203.0.113.0/24"] },
 * });
 * ```
 *
 * ### Sharing a Cluster between stages
 * One cluster per stage is the default: it keeps stages apart. Stages can
 * share one instead, with a database each. Every stage's deploy then opens
 * the shared cluster as its owner, so a mistake in one stage can reach the
 * data of another. The stage that owns the cluster must be deployed first.
 *
 * **Example:** Use the `prod` stage's cluster everywhere
 * ```typescript
 * import * as Surrealdb from "@alchemy.run/surrealdb";
 * import * as Alchemy from "alchemy";
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 * import * as Effect from "effect/Effect";
 *
 * export const Cluster = Effect.gen(function* () {
 *   const { stage } = yield* Alchemy.Stack;
 *   if (stage !== "prod") return yield* Surrealdb.Cluster.ref("Cluster", { stage: "prod" });
 *   return yield* Surrealdb.Cluster("Cluster").pipe(RemovalPolicy.protect());
 * });
 * ```
 *
 * ### Looking up an existing cluster
 * `Cluster.lookup` references a cluster Alchemy doesn't manage (created on
 * the dashboard or by another stack). It is read during plan/deploy, never
 * created, updated or deleted.
 *
 * **Example:** Put a database on a cluster this stack doesn't manage
 * ```typescript
 * const cluster = Surrealdb.Cluster.lookup({ name: "shared" });
 * const db = yield* Surrealdb.Database("Db", { cluster, namespace: "app" });
 * ```
 *
 * ### Adopting a Cluster
 * SurrealDB has no tags, so Alchemy recognizes its own clusters by their
 * generated names. A cluster that already has the `name` you chose is refused
 * unless you adopt it.
 *
 * **Example:** Take over a cluster made on the dashboard
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * const cluster = yield* Surrealdb.Cluster("Cluster", { name: "app" }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Cluster
 */
export const Cluster = Resource<Cluster>("Surrealdb.Cluster");

const DEFAULT_REGION = "cloudflare-world";
const EARTH = "cloudflare_surrealdb";

/** Closed to guests, and to scripting, which Earth does not run; otherwise open; the API takes capabilities whole. */
const BASE_CAPABILITIES: cloud.CloudClusterCapabilities = {
  allow_scripting: false,
  allow_guests: false,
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
};

type ClusterKey = cloud.GetClusterRequest;

const earthResource = (cluster: cloud.CloudCluster) =>
  cluster.resources.find((resource) => resource.component_type === EARTH);

const isLeaving = ({ state }: cloud.CloudCluster) => state === "deleting" || state === "deleted";

/** Only `NotFound` on the cluster's own read means gone; `Forbidden` propagates. */
const findById = (key: ClusterKey) =>
  cloud.getCluster(key).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const findByName = (orgID: string, name: string) =>
  cloud.listClusters.items({ orgID }).pipe(
    Stream.filter((cluster) => cluster.name === name && earthResource(cluster) !== undefined),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

const earthProduct = (orgID: string) =>
  cloud.listProducts.items({ orgID }).pipe(
    Stream.filter((product) => product.components.some(({ type }) => type === EARTH)),
    Stream.runHead,
    Effect.flatMap(
      Option.match({
        onSome: Effect.succeed,
        onNone: () =>
          new EarthNotAvailable({
            message: `SurrealDB Cloud offers no Earth product to organization ${orgID}`,
          }),
      }),
    ),
  );

/** Every wait in this file: 45 polls two seconds apart. Earth settles in seconds. */
const settle = { schedule: Schedule.spaced("2 seconds"), times: 45 };

const pending = ({ id, name, state }: cloud.CloudCluster) =>
  new ClusterPending({
    message: `SurrealDB cluster ${name} is still ${state}`,
    clusterId: id,
    state,
  });

const unavailable = ({ id, name, state, disabled_cause }: cloud.CloudCluster) =>
  new ClusterUnavailable({
    message: `SurrealDB cluster ${name} is ${state}${disabled_cause ? ` (${disabled_cause})` : ""}`,
    clusterId: id,
    state,
  });

/**
 * Wait until no change is being applied. A `failed` cluster is returned too:
 * SurrealDB takes new settings for one, which is how a refused setting is
 * corrected.
 */
const waitUntilSettled = (key: ClusterKey) =>
  Effect.gen(function* () {
    const cluster = yield* cloud.getCluster(key);
    switch (cluster.state) {
      case "ready":
      case "failed":
        return cluster;
      case "disabled":
      case "deleting":
      case "deleted":
        return yield* unavailable(cluster);
      // `creating`, `updating`, and any state SurrealDB adds later.
      default:
        return yield* pending(cluster);
    }
  }).pipe(Effect.retry({ while: (error) => error._tag === "ClusterPending", ...settle }));

const waitUntilGone = (key: ClusterKey) =>
  cloud.getCluster(key).pipe(
    Effect.flatMap(pending),
    Effect.retry({ while: (error) => error._tag === "ClusterPending", ...settle }),
    Effect.catchTag("NotFound", () => Effect.void),
  );

// SurrealDB takes names of at least 256 characters, so none is ever cut.
const generatedName = (id: string) => createPhysicalName({ id, lowercase: true, maxLength: 255 });

/** `<stack>-<id>-<stage>-<instance id>`, as `generatedName` makes it; nuke spares every other. */
const GENERATED_NAME = /^.+-.+-.+-[a-z2-7]{16}$/;

const desiredCapabilities = (
  news: ClusterProps,
  observed: cloud.CloudClusterCapabilities,
): cloud.CloudClusterCapabilities => ({
  ...observed,
  allow_guests: news.allowGuests ?? false,
});

const normalizeNetwork = (network: cloud.CloudClusterNetwork | null | undefined) => ({
  allow: network?.allow ?? [],
  deny: network?.deny ?? [],
});

const toAttributes = (
  orgID: string,
  cluster: cloud.CloudCluster,
  settings: cloud.CloudClusterCloudflareSettings,
): ClusterAttributes => ({
  organization: orgID,
  clusterId: cluster.id,
  name: cluster.name,
  hostname: cluster.hostname,
  endpoint: `wss://${cluster.hostname}/rpc`,
  httpEndpoint: `https://${cluster.hostname}/rpc`,
  region: settings.region,
  locationHint: settings.location_hint ?? undefined,
  cells: earthResource(cluster)?.replicas,
});

const describe = (orgID: string, cluster: cloud.CloudCluster) =>
  cloud
    .getClusterCloudflare({ orgID, clusterID: cluster.id })
    .pipe(Effect.map((settings) => toAttributes(orgID, cluster, settings)));

export const ClusterProvider = () =>
  Provider.succeed(Cluster, {
    // The hostname comes from the id, so a rename keeps it.
    stables: [
      "organization",
      "clusterId",
      "hostname",
      "endpoint",
      "httpEndpoint",
      "region",
      "locationHint",
    ],

    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      const moved = news.organization !== undefined && news.organization !== output.organization;
      if (
        moved ||
        (news.region !== undefined && news.region !== output.region) ||
        (news.locationHint !== undefined && news.locationHint !== output.locationHint)
      ) {
        return {
          action: "replace",
          // Names are unique per organization, so an explicit one must be freed first.
          deleteFirst: !moved && news.name !== undefined && news.name === output.name,
        } as const;
      }
    }),

    lookup: Effect.fn(function* ({ name }) {
      const orgID = yield* organization;
      const cluster = yield* findByName(orgID, name);
      if (cluster === undefined || isLeaving(cluster)) return undefined;
      return yield* describe(orgID, cluster);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const orgID = output?.organization ?? olds?.organization ?? (yield* organization);
      const name = output?.name ?? olds?.name ?? (yield* generatedName(id));
      const cluster = output
        ? yield* findById({ orgID, clusterID: output.clusterId })
        : yield* findByName(orgID, name);
      if (cluster === undefined || isLeaving(cluster)) return undefined;
      const attributes = yield* describe(orgID, cluster);
      // Only an explicit name can be another owner's.
      return output !== undefined || olds?.name === undefined
        ? attributes
        : unownedUnlessPrevious(attributes, previous, "clusterId");
    }),

    reconcile: Effect.fn(function* ({ id, news, output, session }) {
      const orgID = output?.organization ?? news.organization ?? (yield* organization);
      const name = news.name ?? output?.name ?? (yield* generatedName(id));
      // Only a generated name proves ownership, so only it is searched for here;
      // `read` has already settled who owns an explicit one.
      const findOwn = news.name === undefined ? findByName(orgID, name) : Effect.undefined;

      // Observe: by immutable id, then by name in case an earlier run lost its state.
      let cluster = output && (yield* findById({ orgID, clusterID: output.clusterId }));
      cluster ??= yield* findOwn;
      if (cluster !== undefined && isLeaving(cluster)) {
        yield* waitUntilGone({ orgID, clusterID: cluster.id });
        cluster = undefined;
      }

      // Ensure: the API has no idempotency key, so the create is sent once.
      if (cluster === undefined) {
        yield* session.note(`Creating SurrealDB cluster ${name}...`);
        const product = yield* earthProduct(orgID);
        cluster = yield* cloud
          .createCluster({
            orgID,
            name,
            product_id: product.id,
            region: news.region ?? DEFAULT_REGION,
            cloudflare: {
              location_hint: news.locationHint,
              capabilities: desiredCapabilities(news, BASE_CAPABILITIES),
              network: news.network,
            },
          })
          .pipe(
            cloud.Retry.none,
            Effect.catchTag("ClusterAlreadyExists", (error) =>
              Effect.flatMap(findOwn, (own) => (own ? Effect.succeed(own) : Effect.fail(error))),
            ),
            write,
          );
      }
      const key = { orgID, clusterID: cluster.id };
      cluster = yield* waitUntilSettled(key);

      // Sync the name.
      if (cluster.name !== name) {
        cluster = yield* write(cloud.renameCluster({ ...key, name }));
      }

      // Sync the settings. A write that changes nothing still restarts the
      // cluster into `updating`, so each step compares what it observed first.
      let settings = yield* cloud.getClusterCloudflare(key);
      const capabilities = desiredCapabilities(news, settings.capabilities);
      const sameNetwork = deepEqual(
        normalizeNetwork(settings.network),
        normalizeNetwork(news.network),
      );
      if (!sameNetwork || !deepEqual(settings.capabilities, capabilities)) {
        settings = yield* write(
          cloud.updateClusterCloudflare({ ...key, capabilities, network: news.network ?? null }),
        );
        cluster = yield* waitUntilSettled(key);
      }
      if (cluster.state === "failed") return yield* unavailable(cluster);

      // Sync the cells.
      const earth = earthResource(cluster);
      if (news.cells !== undefined && earth !== undefined && earth.replicas !== news.cells) {
        yield* write(
          cloud.resizeClusterResource({ ...key, resourceID: earth.id, replicas: news.cells }),
        );
        cluster = yield* waitUntilSettled(key);
        if (cluster.state === "failed") return yield* unavailable(cluster);
      }

      return toAttributes(orgID, cluster, settings);
    }),

    delete: Effect.fn(function* ({ output }) {
      const key = { orgID: output.organization, clusterID: output.clusterId };
      // Observe first: a credential that can only read is refused with a 403
      // even for a cluster that is already gone.
      const cluster = yield* findById(key);
      if (cluster === undefined) return;
      yield* cloud.deleteCluster(key).pipe(
        // Refused while `creating` or `updating`; accepted again while `deleting`.
        Effect.retry({ while: (error) => error._tag === "InvalidClusterState", ...settle }),
        write,
        Effect.andThen(waitUntilGone(key)),
        Effect.catchTags({
          NotFound: () => Effect.void,
          ClusterPending: ({ message }) => Effect.fail(new Provider.DeleteInProgress({ message })),
        }),
      );
    }),

    // Owned means named by Alchemy: clusters have no tags.
    list: Effect.fn(function* () {
      const organizations = yield* cloud.listOrganizations({});
      const owned = yield* Effect.forEach(organizations, ({ id: orgID }) =>
        cloud.listClusters.items({ orgID }).pipe(
          Stream.filter(
            (cluster) =>
              GENERATED_NAME.test(cluster.name) &&
              earthResource(cluster) !== undefined &&
              !isLeaving(cluster),
          ),
          Stream.mapEffect((cluster) => describe(orgID, cluster)),
          Stream.runCollect,
        ),
      );
      return owned.flat();
    }),
  });
