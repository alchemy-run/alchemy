import {
  diffMigrations,
  migrationAttributesOf,
  migrationsAttrs,
  migrationsInputOf,
  stampedOf,
  type MigrationAttributes,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import * as rds from "@distilled.cloud/aws/rds";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags } from "alchemy/Tags";
import { toWireSeconds } from "alchemy/Util/Duration";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import type { DBCluster } from "./DBCluster.ts";
import { runBranchMigrations, type MigrationsTransport } from "./Migrations.ts";

/**
 * The branch could not be created, or did not become available in time.
 * `status` is the last status RDS reported (`failed`,
 * `insufficient-capacity`, `incompatible-network`, or `creating` on a
 * timeout).
 */
export class RDSBranchNotReady extends Data.TaggedError("RDSBranchNotReady")<{
  readonly message: string;
  readonly branchName: string;
  readonly status: string | undefined;
}> {}

/** `name` is malformed, `ttl` and `parentBranch` were both set, or a value is out of range. */
export class RDSBranchInvalidProps extends Data.TaggedError("RDSBranchInvalidProps")<{
  readonly message: string;
}> {}

export interface BranchProps {
  /**
   * The Aurora PostgreSQL cluster to branch: a `DBCluster`, or the
   * identifier or ARN of an existing one. Branching needs Aurora PostgreSQL
   * 17 or later, and a cluster with the RDS Data API enabled can't be
   * branched (`dataApi: false` on `AWS.RDS.Aurora`). Changing it replaces
   * the branch.
   */
  cluster: DBCluster | string;
  /**
   * Branch name, unique within the cluster: 1–63 letters, digits and
   * hyphens, starting with a letter, with no trailing or consecutive
   * hyphens. If omitted, Alchemy generates one.
   * Changing it replaces the branch.
   */
  name?: string;
  /**
   * Fork from another branch of the same cluster instead of the cluster
   * itself: a `Branch`, or the name of an existing one. The parent must have
   * been created from the cluster (one child level). The branch expires with
   * its parent, so `ttl` can't be set. Changing it replaces the branch.
   */
  parentBranch?: Branch | string;
  /**
   * How long the branch lives (e.g. `"7 days"`), from 1 hour to 90 days.
   * Aurora deletes the branch when it ends, and the next deploy forks a
   * fresh one from the source's current data. Can't be set with
   * `parentBranch`. Changing it replaces the branch.
   *
   * @default "90 days"
   */
  ttl?: Duration.Input;
  /**
   * Maximum capacity of the branch's serverless compute, in Aurora capacity
   * units: 1 to 64 in steps of 0.5 (1 to 4 on a free plan account). The
   * minimum is always 0. Changing it replaces the branch.
   *
   * @default 16
   */
  maxCapacity?: number;
  /**
   * How long the branch can be idle before its compute pauses (e.g.
   * `"10 minutes"`), from 5 minutes to 24 hours. Changing it replaces the
   * branch.
   *
   * @default "5 minutes"
   */
  autoPause?: Duration.Input;
  /**
   * SQL migrations to apply on deploy, once the branch is available. They
   * run against the branch only, never its source. Accepts a directory, a
   * `Drizzle.Schema` resource, or `{ dir, table?, drizzleSchema?, drizzleTable? }`.
   * `drizzleSchema` applies to PostgreSQL only; `drizzleTable` applies to
   * PostgreSQL and MySQL.
   *
   * A branch starts with its source's `__alchemy_migrations` table, so only
   * files the source has not applied run. Adding a file is an in-place
   * update.
   *
   * History is forward-only and linear. A new file must sort after every
   * applied one, or the deploy fails with `NonLinearMigrationHistoryError`;
   * an edited or deleted applied file fails with
   * `RewrittenMigrationHistoryError`. See
   * [Migrations](https://alchemy.run/sql/effect-sql/migrations#change-migration-history-safely).
   */
  migrations?: MigrationsInput;
  /**
   * How `migrations` reach the branch: `"direct"` (a connection from the
   * deploying machine to the branch endpoint, which needs a network route),
   * or an `AWS.RDS.MigrationRunner` in the cluster's VPC. A branch has no
   * Data API.
   *
   * @default "direct"
   */
  migrationsTransport?: Exclude<MigrationsTransport, "data-api">;
  /**
   * ARN of a Secrets Manager secret holding the `username` and `password`
   * that `migrations` authenticate with. A branch has the same database
   * users as its source.
   *
   * @default the root cluster's RDS-managed master user secret
   */
  migrationsSecretArn?: string;
  /**
   * Database `migrations` run in.
   *
   * @default the root cluster's `databaseName`, or `postgres`
   */
  migrationsDatabase?: string;
  /**
   * User-defined tags. The only setting that updates in place.
   */
  tags?: Record<string, string>;
}

export interface Branch extends Resource<
  "AWS.RDS.Branch",
  BranchProps,
  {
    /** Name of the branch. */
    branchName: string;
    /** ARN of the branch. */
    branchArn: string;
    /**
     * Region-unique, immutable identifier of the branch. It changes when the
     * branch is re-created after it expires.
     */
    branchResourceId: string | undefined;
    /** Identifier of the root DB cluster of the branch. */
    dbClusterIdentifier: string;
    /** ARN of the root DB cluster of the branch. */
    dbClusterArn: string | undefined;
    /** ARN of what the branch was forked from: the root cluster, or a branch. */
    sourceArn: string | undefined;
    /** DNS address of the branch's read/write endpoint. */
    endpoint: string | undefined;
    /** Port the branch listens on. */
    port: number | undefined;
    /** Database engine of the branch (`aurora-postgresql`). */
    engine: string | undefined;
    /** Engine version of the branch. Aurora manages it. */
    engineVersion: string | undefined;
    /** Status of the branch (e.g. `available`). */
    status: string | undefined;
    /** Time to live, in seconds after the branch was created. */
    ttlSeconds: number | undefined;
    /** When the branch was created (ISO 8601). */
    createdAt: string | undefined;
    /** When Aurora deletes the branch (ISO 8601). */
    expiresAt: string | undefined;
    /** Maximum capacity of the branch, in Aurora capacity units. */
    maxCapacity: number | undefined;
    /** Seconds the branch can be idle before its compute pauses. */
    autoPauseSeconds: number | undefined;
    /** Whether the RDS Data API is enabled for the branch. */
    httpEndpointEnabled: boolean | undefined;
    /** Whether IAM database authentication is enabled for the branch. */
    iamDatabaseAuthenticationEnabled: boolean | undefined;
    /** Whether the branch is reachable over the internet without a VPC. */
    internetAccessGatewayEnabled: boolean | undefined;
    /** Name of the branch's DB subnet group, inherited from the source. */
    dbSubnetGroupName: string | undefined;
    /** Security groups of the branch, inherited from the source. */
    vpcSecurityGroupIds: string[];
    /** Tags on the branch. */
    tags: Record<string, string>;
    /** Directory of the applied SQL migrations. */
    migrationsDir: string | undefined;
    /** Migration bookkeeping table. */
    migrationsTable: string | undefined;
    /** Applied migration content hashes. */
    migrationsHashes: Record<string, string>;
  },
  never,
  Providers,
  BranchLookup
> {}

/**
 * Props for {@link Branch.lookup}: find a branch this stack doesn't manage,
 * in the ambient account and region.
 */
export interface BranchLookup {
  /** Identifier or ARN of the root DB cluster. */
  dbClusterIdentifier: string;
  /** Name of the branch. */
  branchName: string;
}

/**
 * A branch of an Aurora PostgreSQL cluster: an isolated, copy-on-write copy
 * of the cluster's data with its own read/write endpoint and its own
 * serverless compute, which scales to zero when idle.
 *
 * A branch keeps its source's network, encryption, parameters, database
 * users and roles. Aurora deletes it when its `ttl` ends, and it has no
 * backups or failover, so use it for development, previews and testing
 * migrations rather than production. Only `tags` and `migrations` update in
 * place; every other change forks a new branch.
 *
 * Branching is in preview: Aurora PostgreSQL 17 and later, in `us-east-2`,
 * `eu-central-1` and `ap-south-1`. A cluster with the RDS Data API enabled
 * can't be branched, and a branch has no Data API of its own.
 *
 * ### Creating a Branch
 * **Example:** Branch a cluster
 * ```typescript
 * const db = yield* AWS.RDS.Aurora("AppDb", {
 *   subnetIds: [subnetA.subnetId, subnetB.subnetId],
 *   securityGroupIds: [dbSecurityGroup.groupId],
 *   // a cluster with the Data API enabled can't be branched
 *   dataApi: false,
 * });
 * const preview = yield* AWS.RDS.Branch("Preview", {
 *   cluster: db.cluster,
 * });
 * ```
 *
 * **Example:** Branch a production cluster another stack owns
 * ```typescript
 * const prod = AWS.RDS.DBCluster.lookup({ dbClusterIdentifier: "app-prod" });
 * const branch = yield* AWS.RDS.Branch("Db", {
 *   cluster: prod,
 *   ttl: "7 days",
 * });
 * ```
 *
 * ### Branching from another branch
 * **Example:** Fork a feature branch from staging
 * ```typescript
 * const staging = yield* AWS.RDS.Branch("Staging", { cluster: prod, ttl: "30 days" });
 * // no `ttl`: it expires with its parent
 * const feature = yield* AWS.RDS.Branch("Feature", {
 *   cluster: prod,
 *   parentBranch: staging,
 * });
 * ```
 *
 * ### Compute
 * **Example:** Cap capacity and pause later
 * ```typescript
 * const branch = yield* AWS.RDS.Branch("Db", {
 *   cluster: prod,
 *   maxCapacity: 4,
 *   autoPause: "10 minutes",
 * });
 * ```
 *
 * ### Migrations
 * **Example:** Test migrations on a branch through an in-VPC runner
 * ```typescript
 * const runner = yield* AWS.RDS.MigrationRunner("MigrationRunner", {
 *   subnetIds: [subnetA.subnetId, subnetB.subnetId],
 *   securityGroupIds: [runnerSecurityGroup.groupId],
 * });
 * // the branch starts with the cluster's applied history, so only the
 * // files production has not run are applied, and only to the branch
 * const branch = yield* AWS.RDS.Branch("Db", {
 *   cluster: prod,
 *   migrations: "./migrations",
 *   migrationsTransport: runner,
 * });
 * ```
 *
 * **Example:** Apply migrations directly from the deploying machine
 * ```typescript
 * // needs a network route to the branch endpoint (VPN, bastion, public
 * // subnets) and, here, credentials other than the managed master secret
 * const branch = yield* AWS.RDS.Branch("Db", {
 *   cluster: prod,
 *   migrations: "./migrations",
 *   migrationsSecretArn: migrator.secretArn,
 * });
 * ```
 *
 * ### Connecting from a Function
 * **Example:** IAM database authentication
 * ```typescript
 * const connect = yield* AWS.RDS.Connect(branch, {
 *   auth: "iam",
 *   username: "app_iam",
 *   database: "app",
 * });
 * ```
 *
 * ### Looking up an existing branch
 * `Branch.lookup` references a branch Alchemy doesn't manage (created in the
 * console, by an agent, or by another stack). It is read during plan/deploy
 * and never created, updated or deleted.
 *
 * **Example:** Reference an existing branch
 * ```typescript
 * const existing = AWS.RDS.Branch.lookup({
 *   dbClusterIdentifier: "app-prod",
 *   branchName: "pr-184",
 * });
 * const endpoint = existing.endpoint;
 * ```
 *
 * @see https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-branching.html
 *
 * @resource
 */
export const Branch = Resource<Branch>("AWS.RDS.Branch");

const DEFAULT_TTL: Duration.Input = "90 days";
// A letter, then letters and digits with single hyphens between them.
const BRANCH_NAME_REGEX = /^[A-Za-z](?:-?[A-Za-z0-9])*$/;
const MAX_BRANCH_NAME_LENGTH = 63;
const MIN_TTL_SECONDS = 3_600;
const MAX_TTL_SECONDS = 7_776_000;
const MIN_MAX_CAPACITY = 1;
const MAX_MAX_CAPACITY = 64;
const MIN_AUTO_PAUSE_SECONDS = 300;
const MAX_AUTO_PAUSE_SECONDS = 86_400;

/**
 * Validate `BranchProps` against Aurora PostgreSQL branching limits before
 * making any AWS API calls.
 */
const validateBranchProps = (
  news: Pick<BranchProps, "name" | "parentBranch" | "ttl" | "maxCapacity" | "autoPause">,
): RDSBranchInvalidProps | undefined => {
  if (
    news.name !== undefined &&
    (news.name.length > MAX_BRANCH_NAME_LENGTH || !BRANCH_NAME_REGEX.test(news.name))
  ) {
    return new RDSBranchInvalidProps({
      message: `\`name\` must be 1–63 letters, digits, or hyphens, starting with a letter, with no trailing or consecutive hyphens (got ${JSON.stringify(news.name)})`,
    });
  }
  const parentBranch = branchNameOf(news.parentBranch);
  if (parentBranch !== undefined && news.ttl !== undefined) {
    return new RDSBranchInvalidProps({
      message:
        "`ttl` can't be set with `parentBranch`: a branch of a branch expires with its parent",
    });
  }
  if (parentBranch === undefined && news.ttl !== undefined) {
    const ttlSeconds = toWireSeconds(news.ttl);
    if (ttlSeconds === undefined || ttlSeconds < MIN_TTL_SECONDS || ttlSeconds > MAX_TTL_SECONDS) {
      return new RDSBranchInvalidProps({
        message: `\`ttl\` must be between 1 hour (${MIN_TTL_SECONDS}s) and 90 days (${MAX_TTL_SECONDS}s), got ${ttlSeconds}s`,
      });
    }
  }
  if (news.maxCapacity !== undefined) {
    const isHalfStep = Math.round(news.maxCapacity * 2) === news.maxCapacity * 2;
    if (
      !Number.isFinite(news.maxCapacity) ||
      news.maxCapacity < MIN_MAX_CAPACITY ||
      news.maxCapacity > MAX_MAX_CAPACITY ||
      !isHalfStep
    ) {
      return new RDSBranchInvalidProps({
        message: `\`maxCapacity\` must be between ${MIN_MAX_CAPACITY} and ${MAX_MAX_CAPACITY} ACUs in 0.5 increments, got ${news.maxCapacity}`,
      });
    }
  }
  if (news.autoPause !== undefined) {
    const autoPauseSeconds = toWireSeconds(news.autoPause);
    if (
      autoPauseSeconds === undefined ||
      autoPauseSeconds < MIN_AUTO_PAUSE_SECONDS ||
      autoPauseSeconds > MAX_AUTO_PAUSE_SECONDS
    ) {
      return new RDSBranchInvalidProps({
        message: `\`autoPause\` must be between 5 minutes (${MIN_AUTO_PAUSE_SECONDS}s) and 24 hours (${MAX_AUTO_PAUSE_SECONDS}s), got ${autoPauseSeconds}s`,
      });
    }
  }
  return undefined;
};

const toTagRecord = (
  tags: Array<{ Key?: string; Value?: string }> | undefined,
): Record<string, string> =>
  Object.fromEntries(
    (tags ?? [])
      .filter(
        (tag): tag is { Key: string; Value: string } =>
          typeof tag.Key === "string" && typeof tag.Value === "string",
      )
      .map((tag) => [tag.Key, tag.Value]),
  );

/** `my-cluster` from `arn:aws:rds:us-east-2:123456789012:cluster:my-cluster`. */
const identifierOfArn = (arn: string | undefined): string | undefined => arn?.split(":")[6];

// Resource-valued props arrive resolved to the resource's attributes; an
// unresolved one (planning a not-yet-created cluster) has no plain identifier.
const clusterIdentifierOf = (cluster: unknown): string | undefined =>
  typeof cluster === "string"
    ? cluster
    : typeof (cluster as { dbClusterIdentifier?: unknown } | undefined)?.dbClusterIdentifier ===
        "string"
      ? (cluster as { dbClusterIdentifier: string }).dbClusterIdentifier
      : undefined;

const branchNameOf = (branch: unknown): string | undefined =>
  typeof branch === "string"
    ? branch
    : typeof (branch as { branchName?: unknown } | undefined)?.branchName === "string"
      ? (branch as { branchName: string }).branchName
      : undefined;

/** A cluster identifier or ARN, reduced to the identifier for comparison. */
const normalizeClusterIdentifier = (identifier: string | undefined) =>
  identifier?.startsWith("arn:") ? identifierOfArn(identifier) : identifier;

const toAttrs = (
  branch: rds.Branch,
  migrations: MigrationAttributes,
): Branch["Attributes"] | undefined =>
  branch.BranchName && branch.BranchArn
    ? {
        branchName: branch.BranchName,
        branchArn: branch.BranchArn,
        branchResourceId: branch.BranchResourceId,
        dbClusterIdentifier: identifierOfArn(branch.RootArn) ?? "",
        dbClusterArn: branch.RootArn,
        sourceArn: branch.SourceArn,
        endpoint: branch.Endpoint,
        port: branch.Port,
        engine: branch.Engine,
        engineVersion: branch.EngineVersion,
        status: branch.Status,
        ttlSeconds: branch.TtlSeconds,
        createdAt: branch.BranchCreateTime?.toISOString(),
        expiresAt: branch.BranchExpiryTime?.toISOString(),
        maxCapacity: branch.ScalingConfiguration?.MaxCapacity,
        autoPauseSeconds: branch.ScalingConfiguration?.SecondsUntilAutoPause,
        httpEndpointEnabled: branch.HttpEndpointEnabled,
        iamDatabaseAuthenticationEnabled: branch.IAMDatabaseAuthenticationEnabled,
        internetAccessGatewayEnabled: branch.InternetAccessGatewayEnabled,
        dbSubnetGroupName: branch.DBSubnetGroup,
        vpcSecurityGroupIds: (branch.VpcSecurityGroups ?? []).flatMap((group) =>
          group.VpcSecurityGroupId ? [group.VpcSecurityGroupId] : [],
        ),
        tags: toTagRecord(branch.TagList),
        ...migrations,
      }
    : undefined;

export const BranchProvider = () =>
  Provider.effect(
    Branch,
    Effect.gen(function* () {
      const toName = (id: string, name: string | undefined) =>
        name ? Effect.succeed(name) : createPhysicalName({ id, maxLength: 63 });

      // A branch that is `deleting` still describes, and still holds its
      // name, until RDS finishes removing it.
      const readBranch = Effect.fn(function* (dbClusterIdentifier: string, branchName: string) {
        const response = yield* rds
          .describeBranches({ DBClusterIdentifier: dbClusterIdentifier, BranchName: branchName })
          .pipe(
            Effect.catchTag(
              // No branch can have a malformed name.
              ["BranchNotFoundFault", "DBClusterNotFoundFault", "InvalidBranchName"],
              () => Effect.undefined,
            ),
          );
        return response?.Branches?.[0];
      });

      const waitUntilGone = (dbClusterIdentifier: string, branchName: string) =>
        readBranch(dbClusterIdentifier, branchName).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (branch) => branch === undefined,
            times: 120,
          }),
        );

      // Branch compute is serverless and creation copies no data, so a
      // branch is normally available within a few minutes.
      const waitUntilAvailable = (dbClusterIdentifier: string, branchName: string) =>
        readBranch(dbClusterIdentifier, branchName).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (branch) => branch?.Status !== "creating",
            times: 180,
          }),
          Effect.flatMap((branch) =>
            branch?.Status === "available"
              ? Effect.succeed(branch)
              : Effect.fail(
                  new RDSBranchNotReady({
                    message:
                      branch?.Status === "creating"
                        ? `Branch '${branchName}' of DB cluster '${dbClusterIdentifier}' is still creating`
                        : `Branch '${branchName}' of DB cluster '${dbClusterIdentifier}' could not be created (status: ${branch?.Status ?? "not found"})`,
                    branchName,
                    status: branch?.Status,
                  }),
                ),
          ),
        );

      const scalingOf = (props: Pick<BranchProps, "maxCapacity" | "autoPause">) => ({
        maxCapacity: props.maxCapacity,
        autoPauseSeconds: toWireSeconds(props.autoPause),
      });

      return {
        stables: ["branchName", "dbClusterIdentifier", "dbClusterArn"],
        list: () =>
          rds.describeBranches.pages({}).pipe(
            Stream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk).flatMap((page) =>
                (page.Branches ?? []).flatMap((branch) => {
                  const attrs = toAttrs(branch, migrationAttributesOf(undefined));
                  return attrs ? [attrs] : [];
                }),
              ),
            ),
          ),
        diff: Effect.fn(function* ({ olds, news, output }) {
          const pending = news as Partial<BranchProps>;
          // The source is a creation input: one only known at apply time
          // cannot be proven unchanged, and reconcile never re-forks a
          // branch that exists.
          if (output && !isResolved([pending.cluster, pending.parentBranch])) {
            return { action: "replace" } as const;
          }
          if (!isResolved(news)) return undefined;
          if (output) {
            // Auto-generated names are engine-owned: the deployed name stays
            // authoritative. Only an explicit name can rename (replace).
            const newName = news.name ?? output.branchName;
            const newCluster = normalizeClusterIdentifier(clusterIdentifierOf(news.cluster));
            const oldParent = branchNameOf(olds?.parentBranch);
            const newParent = branchNameOf(news.parentBranch);
            const oldScaling = scalingOf(olds ?? {});
            const newScaling = scalingOf(news);
            if (
              newName !== output.branchName ||
              newCluster !== output.dbClusterIdentifier ||
              oldParent !== newParent ||
              // A child's lifetime is its parent's, so `ttl` only counts
              // for a branch of the cluster.
              (newParent === undefined &&
                toWireSeconds(olds?.ttl ?? DEFAULT_TTL) !==
                  toWireSeconds(news.ttl ?? DEFAULT_TTL)) ||
              oldScaling.maxCapacity !== newScaling.maxCapacity ||
              oldScaling.autoPauseSeconds !== newScaling.autoPauseSeconds
            ) {
              // A generated name changes with the replacement, so the new
              // branch is created beside the old one and its child branches
              // move over before the old one is deleted. An explicit name
              // is unique within the cluster and has to be freed first,
              // which Aurora refuses while the branch has children.
              return {
                action: "replace",
                deleteFirst:
                  news.name !== undefined &&
                  newName === output.branchName &&
                  newCluster === output.dbClusterIdentifier,
              } as const;
            }
          }
          // Aurora deleted the branch when its lifetime ended: reconcile
          // forks a fresh one under the same name.
          if (
            output?.expiresAt !== undefined &&
            Date.parse(output.expiresAt) <= (yield* Clock.currentTimeMillis)
          ) {
            return { action: "update" } as const;
          }
          if (yield* diffMigrations({ news, output })) {
            return { action: "update" } as const;
          }
          return undefined;
        }),
        lookup: Effect.fn(function* ({ dbClusterIdentifier, branchName }) {
          const branch = yield* readBranch(dbClusterIdentifier, branchName);
          return branch && branch.Status !== "deleting"
            ? toAttrs(branch, migrationAttributesOf(undefined))
            : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          // Planning a create reads with the desired props: reject invalid
          // ones before they reach RDS, which refuses a malformed name.
          const invalid = output === undefined && olds ? validateBranchProps(olds) : undefined;
          if (invalid) {
            return yield* invalid;
          }
          const dbClusterIdentifier =
            output?.dbClusterIdentifier ?? clusterIdentifierOf(olds?.cluster);
          if (!dbClusterIdentifier) return undefined;
          const branchName = output?.branchName ?? (yield* toName(id, olds?.name));
          const branch = yield* readBranch(dbClusterIdentifier, branchName);
          // An expired branch is being deleted by Aurora, or already gone.
          if (!branch || branch.Status === "deleting") return undefined;
          // A branch re-created under the same name is not the one whose
          // migrations state recorded.
          const attrs = toAttrs(
            branch,
            migrationAttributesOf(
              output?.branchResourceId === branch.BranchResourceId ? output : undefined,
            ),
          );
          if (!attrs) return undefined;
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const dbClusterIdentifier =
            output?.dbClusterIdentifier ?? clusterIdentifierOf(news.cluster);
          if (!dbClusterIdentifier) {
            return yield* new RDSBranchInvalidProps({
              message: "`cluster` must be a DBCluster, or a DB cluster identifier or ARN",
            });
          }
          const invalid = validateBranchProps(news);
          if (invalid) {
            return yield* invalid;
          }
          const parentBranch = branchNameOf(news.parentBranch);
          const branchName = output?.branchName ?? (yield* toName(id, news.name));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...internalTags, ...news.tags };

          // Observe. A branch Aurora is deleting (its TTL ended) still holds
          // the name: wait it out, then treat the branch as missing.
          let observed = yield* readBranch(dbClusterIdentifier, branchName);
          if (observed?.Status === "deleting") {
            yield* waitUntilGone(dbClusterIdentifier, branchName);
            observed = undefined;
          }

          // Ensure. Every setting but tags is fixed at creation.
          if (!observed) {
            const scaling = scalingOf(news);
            yield* rds
              .createBranch({
                SourceDBClusterIdentifier: dbClusterIdentifier,
                BranchName: branchName,
                SourceBranchName: parentBranch,
                TtlSeconds:
                  parentBranch === undefined ? toWireSeconds(news.ttl ?? DEFAULT_TTL) : undefined,
                ScalingConfiguration:
                  scaling.maxCapacity !== undefined || scaling.autoPauseSeconds !== undefined
                    ? {
                        MaxCapacity: scaling.maxCapacity,
                        SecondsUntilAutoPause: scaling.autoPauseSeconds,
                      }
                    : undefined,
                Tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              })
              .pipe(
                Effect.catchTag("BranchAlreadyExistsFault", () => Effect.void),
                // A cluster can be branched once it has a writer instance
                // and both are available; one declared in the same stack is
                // still starting its writer when the branch is first
                // reconciled.
                Effect.retry({
                  while: (error) =>
                    error._tag === "BranchSourceHasNoWriter" ||
                    error._tag === "InvalidDBClusterStateFault",
                  schedule: Schedule.spaced("15 seconds"),
                  times: 60,
                }),
              );
          }
          if (!observed || observed.Status === "creating") {
            observed = yield* waitUntilAvailable(dbClusterIdentifier, branchName);
          }
          if (observed.Status !== "available") {
            return yield* new RDSBranchNotReady({
              message: `Branch '${branchName}' of DB cluster '${dbClusterIdentifier}' is not available (status: ${observed.Status})`,
              branchName,
              status: observed.Status,
            });
          }

          // Sync tags against the tags observed on the branch.
          const { removed, upsert } = diffTags(toTagRecord(observed.TagList), desiredTags);
          if (observed.BranchArn && upsert.length > 0) {
            yield* rds.addTagsToResource({ ResourceName: observed.BranchArn, Tags: upsert });
          }
          if (observed.BranchArn && removed.length > 0) {
            yield* rds.removeTagsFromResource({
              ResourceName: observed.BranchArn,
              TagKeys: removed,
            });
          }

          // Sync migrations. A branch forked again after it expired has a
          // new resource id and none of the state recorded for the old one.
          const previous =
            output?.branchResourceId === observed.BranchResourceId ? output : undefined;
          const migrationsInput = migrationsInputOf(news);
          const run = migrationsInput
            ? yield* runBranchMigrations({
                branch: observed,
                input: migrationsInput,
                stamped: stampedOf(previous),
                transport: news.migrationsTransport,
                secretArn: news.migrationsSecretArn,
                database: news.migrationsDatabase,
              })
            : undefined;

          const attrs = toAttrs(
            {
              ...observed,
              TagList: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
            },
            migrationsAttrs({ input: migrationsInput, run, output: previous }),
          );
          if (!attrs) {
            return yield* new RDSBranchNotReady({
              message: `Branch '${branchName}' of DB cluster '${dbClusterIdentifier}' has no name or ARN`,
              branchName,
              status: observed.Status,
            });
          }
          yield* session.note(attrs.branchArn);
          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* rds
            .deleteBranch({
              DBClusterIdentifier: output.dbClusterIdentifier,
              BranchName: output.branchName,
            })
            .pipe(
              Effect.catchTags({
                BranchNotFoundFault: () => Effect.void,
                // The root cluster is gone, and its branches with it.
                DBClusterNotFoundFault: () => Effect.void,
                // A branch already `deleting` (its TTL ended, or an
                // interrupted destroy) rejects a second delete.
                InvalidBranchStateFault: (error) =>
                  readBranch(output.dbClusterIdentifier, output.branchName).pipe(
                    Effect.flatMap((branch) =>
                      branch === undefined || branch.Status === "deleting"
                        ? Effect.void
                        : Effect.fail(error),
                    ),
                  ),
              }),
              // A parent can't be deleted until its child branches are gone.
              Effect.retry({
                while: (error) => error._tag === "InvalidBranchStateFault",
                schedule: Schedule.spaced("5 seconds"),
                times: 12,
              }),
            );
          // Wait until the branch is gone, so the cluster it holds open can
          // be deleted next and an interrupted destroy resumes here.
          yield* waitUntilGone(output.dbClusterIdentifier, output.branchName);
        }),
      };
    }),
  );
