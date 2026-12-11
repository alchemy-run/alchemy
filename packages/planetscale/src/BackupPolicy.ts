import * as planetscale from "@distilled.cloud/planetscale";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { MySQLDatabase } from "./MySQL/MySQLDatabase.ts";
import type { PostgresDatabase } from "./Postgres/PostgresDatabase.ts";
import type { Providers } from "./Providers.ts";

/** Whether the backup policy applies to production or development branches. */
export type BackupPolicyTarget = "production" | "development";

/** Unit for a backup policy's retention period. */
export type BackupPolicyRetentionUnit = "hour" | "day" | "week" | "month" | "year";

/** Unit for how often a backup policy runs. */
export type BackupPolicyFrequencyUnit = "hour" | "day" | "week" | "month";

/**
 * Properties for creating or updating a PlanetScale backup policy.
 */
export interface BackupPolicyProps {
  /**
   * Organization slug. Defaults to the database resource's organization, then
   * to the configured PlanetScale organization. Changing it replaces the
   * backup policy.
   */
  organization?: string;

  /**
   * The database the backup policy belongs to: its name, a
   * {@link MySQLDatabase} or {@link PostgresDatabase} resource, or a
   * `.ref(...)` / `.lookup(...)`. Changing it replaces the backup policy.
   */
  database: string | MySQLDatabase | PostgresDatabase;

  /**
   * Name of the backup policy. If omitted, a unique physical name is generated
   * from the stack, stage, and logical ID. Updates in place.
   */
  name?: string;

  /**
   * Whether the policy applies to production or development branches. Updates
   * in place.
   * @default "production"
   */
  target?: BackupPolicyTarget;

  /**
   * Number of units to retain backups created by this policy. Updates in place.
   */
  retentionValue: number;

  /**
   * Unit for {@link retentionValue} (`"hour"`, `"day"`, `"week"`, `"month"`,
   * or `"year"`). Updates in place.
   */
  retentionUnit: BackupPolicyRetentionUnit;

  /**
   * Number of units between scheduled backups. Updates in place.
   */
  frequencyValue: number;

  /**
   * Unit for {@link frequencyValue} (`"hour"`, `"day"`, `"week"`, or
   * `"month"`). Updates in place.
   */
  frequencyUnit: BackupPolicyFrequencyUnit;

  /**
   * Time of day (UTC) the backup is scheduled to run, in `HH:MM` format
   * (e.g. `"02:00"`). If omitted, PlanetScale chooses a schedule time and
   * Alchemy leaves it unchanged on subsequent deploys. Updates in place.
   */
  scheduleTime?: string;

  /**
   * Day of the week the backup is scheduled (`0` for Sunday through `6` for
   * Saturday). Required for `"week"` and `"month"` frequencies. Updates in
   * place.
   */
  scheduleDay?: number;

  /**
   * Week of the month the backup is scheduled (`0` for the first week through
   * `3` for the fourth week). Required for `"month"` frequency. Updates in
   * place.
   */
  scheduleWeek?: number;
}

/**
 * Props for {@link BackupPolicy.lookup}: find a backup policy this stack
 * doesn't manage by its database and either its policy ID or name.
 */
export type BackupPolicyLookup =
  | {
      /**
       * Organization slug.
       * @default the configured PlanetScale organization
       */
      organization?: string;
      /** Database name. */
      database: string;
      /** Backup policy ID. */
      id: string;
    }
  | {
      /**
       * Organization slug.
       * @default the configured PlanetScale organization
       */
      organization?: string;
      /** Database name. */
      database: string;
      /** Backup policy name. */
      name: string;
    };

/**
 * Output attributes of a deployed PlanetScale backup policy.
 */
export interface BackupPolicyAttributes {
  /** Unique identifier of the backup policy (stable). */
  id: string;
  /** Resolved PlanetScale organization slug (stable). */
  organization: string;
  /** Resolved database name (stable). */
  database: string;
  /** Name of the backup policy. */
  name: string;
  /** Human-readable display name reported by PlanetScale. */
  displayName: string;
  /** Whether the policy targets production or development branches. */
  target: BackupPolicyTarget;
  /** Number of units backups are retained. */
  retentionValue: number;
  /** Unit for the retention period. */
  retentionUnit: BackupPolicyRetentionUnit | (string & {});
  /** Number of units between scheduled backups. */
  frequencyValue: number;
  /** Unit for the backup frequency. */
  frequencyUnit: BackupPolicyFrequencyUnit | (string & {});
  /** Scheduled UTC time of day (`HH:MM`), if set. */
  scheduleTime: string | undefined;
  /** Scheduled day of the week (`0` Sunday through `6` Saturday), if set. */
  scheduleDay: number | undefined;
  /** Scheduled week of the month (`0` first week through `3` fourth week), if set. */
  scheduleWeek: number | undefined;
  /** Whether this is a required system backup policy managed by PlanetScale. */
  required: boolean;
  /** Time at which the backup policy was created (ISO 8601). */
  createdAt: string;
  /**
   * Time at which the backup policy was last updated (ISO 8601), as observed by
   * the last deploy.
   */
  updatedAt: string;
  /** Time at which the backup policy last ran (ISO 8601), if it has run. */
  lastRanAt: string | undefined;
  /** Time at which the backup policy will next run (ISO 8601), if scheduled. */
  nextRunAt: string | undefined;
}

export type BackupPolicy = Resource<
  "Planetscale.BackupPolicy",
  BackupPolicyProps,
  BackupPolicyAttributes,
  never,
  Providers,
  BackupPolicyLookup
>;

/**
 * A scheduled backup policy for a PlanetScale MySQL or PostgreSQL database.
 *
 * Backup policies control how often PlanetScale takes automated backups of a
 * database's production or development branches and how long those backups are
 * retained. PlanetScale automatically creates required default backup policies
 * (`required: true`) on every database; those system policies cannot be edited
 * or deleted, so `BackupPolicy` manages custom policies alongside them.
 *
 * Changing `organization` or `database` replaces the backup policy. All other
 * settings (`name`, `target`, retention, frequency, and schedule fields) update
 * in place.
 *
 * ### Creating a Backup Policy
 * **Example:** Daily production backups for a Postgres database
 * ```typescript
 * const database = yield* Planetscale.PostgresDatabase("Database", {
 *   clusterSize: "PS_10",
 * });
 *
 * const dailyBackups = yield* Planetscale.BackupPolicy("DailyBackups", {
 *   database,
 *   target: "production",
 *   frequencyValue: 1,
 *   frequencyUnit: "day",
 *   retentionValue: 30,
 *   retentionUnit: "day",
 *   scheduleTime: "02:00",
 * });
 * ```
 *
 * **Example:** Weekly backups for a MySQL database
 * ```typescript
 * const database = yield* Planetscale.MySQLDatabase("Database", {
 *   clusterSize: "PS_10",
 * });
 *
 * const weeklyBackups = yield* Planetscale.BackupPolicy("WeeklyBackups", {
 *   database,
 *   name: "weekly-sunday-prod",
 *   target: "production",
 *   frequencyValue: 1,
 *   frequencyUnit: "week",
 *   retentionValue: 12,
 *   retentionUnit: "week",
 *   scheduleTime: "03:00",
 *   scheduleDay: 0,
 * });
 * ```
 *
 * **Example:** Monthly archival backups
 * ```typescript
 * const monthlyBackups = yield* Planetscale.BackupPolicy("MonthlyBackups", {
 *   database,
 *   frequencyValue: 1,
 *   frequencyUnit: "month",
 *   retentionValue: 1,
 *   retentionUnit: "year",
 *   scheduleTime: "04:00",
 *   scheduleDay: 1,
 *   scheduleWeek: 0,
 * });
 * ```
 *
 * ### Updating a Backup Policy
 * **Example:** Extend retention and shift the schedule window in place
 * ```typescript
 * // Updating retention, frequency, target, name, or schedule updates the
 * // existing policy in place without recreating it.
 * const dailyBackups = yield* Planetscale.BackupPolicy("DailyBackups", {
 *   database,
 *   frequencyValue: 1,
 *   frequencyUnit: "day",
 *   retentionValue: 90,
 *   retentionUnit: "day",
 *   scheduleTime: "04:00",
 * });
 * ```
 *
 * ### Looking up a Backup Policy
 * `BackupPolicy.lookup` references a backup policy Alchemy doesn't manage
 * (including PlanetScale's required default policies), found by database and
 * either policy `id` or `name`. It is read during plan/deploy and never
 * created, updated, or deleted.
 *
 * **Example:** Look up an existing backup policy by name
 * ```typescript
 * const policy = Planetscale.BackupPolicy.lookup({
 *   database: "app-db",
 *   name: "daily-production",
 * });
 * ```
 *
 * **Example:** Look up an existing backup policy by ID
 * ```typescript
 * const policy = Planetscale.BackupPolicy.lookup({
 *   database: "app-db",
 *   id: "bpol_0123456789abcdef",
 * });
 * ```
 *
 * @resource
 */
export const BackupPolicy = Resource<BackupPolicy>("Planetscale.BackupPolicy");

export const BackupPolicyProvider = () =>
  Provider.succeed(BackupPolicy, {
    stables: ["id", "organization", "database"],

    diff: Effect.fn(function* ({ news, output }) {
      if (!output) return undefined;
      const org = "organization" in news ? news.organization : undefined;
      if (!("database" in news) || !isResolved(news.database) || !isResolved(org)) {
        return { action: "replace" } as const;
      }
      const organization =
        org ?? databaseOrganization(news.database) ?? (yield* yield* Credentials).organization;
      const database = databaseName(news.database);
      if (output.organization !== organization || output.database !== database) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const organization = props.organization ?? (yield* yield* Credentials).organization;
      const live =
        "id" in props
          ? yield* getBackupPolicy(organization, props.database, props.id)
          : yield* findBackupPolicyByName(organization, props.database, props.name, {
              includeRequired: true,
            });
      return live ? toAttributes(organization, props.database, live) : undefined;
    }),

    read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
      if (output?.id) {
        const live = yield* getBackupPolicy(output.organization, output.database, output.id);
        return live ? toAttributes(output.organization, output.database, live, output) : undefined;
      }
      if (!olds?.database) return undefined;
      const database = databaseName(olds.database);
      if (!database) return undefined;
      const organization = yield* organizationOf(olds);
      const desiredName = yield* resolveName(id, instanceId, olds.name);
      const live = yield* findBackupPolicyByName(organization, database, desiredName, {
        includeRequired: false,
      });
      if (!live) return undefined;
      const attrs = toAttributes(organization, database, live);
      // Auto-generated physical names carry this instance's 80-bit suffix,
      // proving ownership (e.g. interrupted create recovery). Explicit names
      // carry no ownership metadata in PlanetScale, so gate adoption behind
      // `--adopt` / `adopt()`.
      return olds.name === undefined ? attrs : unownedUnlessPrevious(attrs, previous, "id");
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const organization = yield* organizationOf(news);
      const database = databaseName(news.database);
      const desiredName = yield* resolveName(id, instanceId, news.name);
      const desiredTarget: BackupPolicyTarget = news.target ?? "production";

      // 1. Observe — fetch live state by cached id when scoped to the same
      //    org/database, or fall back to matching a non-required policy by name
      //    (interrupted create recovery / adoption).
      const observed =
        output?.id && output.organization === organization && output.database === database
          ? yield* getBackupPolicy(organization, database, output.id)
          : undefined;
      const existing =
        observed ??
        (yield* findBackupPolicyByName(organization, database, desiredName, {
          includeRequired: false,
        }));

      // 2. Ensure — create with the desired configuration when missing.
      let live: planetscale.BackupPolicy;
      if (existing) {
        live = existing;
      } else {
        live = yield* planetscale.createBackupPolicy({
          organization,
          database,
          name: desiredName,
          target: desiredTarget,
          retention_value: news.retentionValue,
          retention_unit: news.retentionUnit,
          frequency_value: news.frequencyValue,
          frequency_unit: news.frequencyUnit,
          schedule_time: news.scheduleTime,
          schedule_day: news.scheduleDay,
          schedule_week: news.scheduleWeek,
        });
      }

      // 3. Sync — compare observed cloud state against desired props and skip
      //    the update call when every managed field already matches.
      if (needsUpdate(live, desiredName, desiredTarget, news)) {
        live = yield* planetscale.updateBackupPolicy({
          organization,
          database,
          id: live.id,
          name: desiredName,
          target: desiredTarget,
          retention_value: news.retentionValue,
          retention_unit: news.retentionUnit,
          frequency_value: news.frequencyValue,
          frequency_unit: news.frequencyUnit,
          schedule_time: news.scheduleTime,
          schedule_day: news.scheduleDay,
          schedule_week: news.scheduleWeek,
        });
      }

      // 4. Return — fresh attributes sourced from live cloud state.
      return toAttributes(organization, database, live);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (!output?.id) return;
      yield* planetscale
        .deleteBackupPolicy({
          organization: output.organization,
          database: output.database,
          id: output.id,
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),

    list: Effect.fn(function* () {
      const { organization } = yield* yield* Credentials;
      const databases = yield* planetscale.listDatabases.items({ organization }).pipe(
        Stream.runCollect,
        Effect.map((chunk) => Array.from(chunk)),
      );
      const rows = yield* Effect.forEach(
        databases,
        (db) =>
          planetscale.listBackupPolicies.items({ organization, database: db.name }).pipe(
            Stream.filter((policy) => !policy.required),
            Stream.map((policy) => toAttributes(organization, db.name, policy)),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            // Skip databases deleted concurrently or outside this token's grants
            // so one restricted database doesn't hide the others.
            Effect.catchTags({
              NotFound: () => Effect.succeed([] as BackupPolicyAttributes[]),
              Forbidden: () => Effect.succeed([] as BackupPolicyAttributes[]),
            }),
          ),
        { concurrency: 10 },
      );
      return rows.flat();
    }),
  });

// Resource references in props reach the provider as the database's
// attributes, so a database prop is either a name or `{ name, organization }`.
type DatabaseInput = string | { readonly name?: string; readonly organization?: string };

const databaseName = (database: BackupPolicyProps["database"]): string => {
  const input = database as unknown as DatabaseInput | undefined;
  if (!input) return "";
  return typeof input === "string" ? input : (input.name ?? "");
};

const databaseOrganization = (database: BackupPolicyProps["database"]): string | undefined => {
  const input = database as unknown as DatabaseInput | undefined;
  return !input || typeof input === "string" ? undefined : input.organization;
};

const organizationOf = Effect.fnUntraced(function* (props: BackupPolicyProps) {
  return (
    props.organization ??
    databaseOrganization(props.database) ??
    (yield* yield* Credentials).organization
  );
});

const resolveName = Effect.fnUntraced(function* (
  id: string,
  instanceId: string,
  name: string | undefined,
) {
  return name ?? (yield* createPhysicalName({ id, instanceId, lowercase: true, maxLength: 63 }));
});

const getBackupPolicy = (organization: string, database: string, id: string) =>
  planetscale
    .getBackupPolicy({ organization, database, id })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const findBackupPolicyByName = (
  organization: string,
  database: string,
  name: string,
  options: { readonly includeRequired: boolean },
) =>
  planetscale.listBackupPolicies.items({ organization, database }).pipe(
    Stream.filter(
      (policy) => policy.name === name && (options.includeRequired || !policy.required),
    ),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const needsUpdate = (
  live: planetscale.BackupPolicy,
  desiredName: string,
  desiredTarget: BackupPolicyTarget,
  news: BackupPolicyProps,
): boolean => {
  if (live.name !== desiredName) return true;
  if (live.target !== desiredTarget) return true;
  if (live.retention_value !== news.retentionValue) return true;
  if (live.retention_unit !== news.retentionUnit) return true;
  if (live.frequency_value !== news.frequencyValue) return true;
  if (live.frequency_unit !== news.frequencyUnit) return true;
  if (news.scheduleTime !== undefined && (live.schedule_time ?? undefined) !== news.scheduleTime) {
    return true;
  }
  if (news.scheduleDay !== undefined && (live.schedule_day ?? undefined) !== news.scheduleDay) {
    return true;
  }
  if (news.scheduleWeek !== undefined && (live.schedule_week ?? undefined) !== news.scheduleWeek) {
    return true;
  }
  return false;
};

const toAttributes = (
  organization: string,
  database: string,
  policy: planetscale.BackupPolicy,
  previous?: BackupPolicyAttributes,
): BackupPolicyAttributes => ({
  id: policy.id,
  organization,
  database,
  name: policy.name,
  displayName: policy.display_name,
  target: policy.target,
  retentionValue: policy.retention_value,
  retentionUnit: policy.retention_unit,
  frequencyValue: policy.frequency_value,
  frequencyUnit: policy.frequency_unit,
  scheduleTime: policy.schedule_time ?? undefined,
  scheduleDay: policy.schedule_day ?? undefined,
  scheduleWeek: policy.schedule_week ?? undefined,
  required: policy.required,
  createdAt: policy.created_at,
  // Scheduled backup runs update `updated_at`, `last_ran_at`, and `next_run_at`
  // without changing policy configuration. Preserve the last-deployed values on
  // refresh (`previous` provided) so drift detection only flags config changes.
  updatedAt: previous ? previous.updatedAt : policy.updated_at,
  lastRanAt: previous ? previous.lastRanAt : (policy.last_ran_at ?? undefined),
  nextRunAt: previous ? previous.nextRunAt : (policy.next_run_at ?? undefined),
});
