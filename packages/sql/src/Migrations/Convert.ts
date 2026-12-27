import * as Effect from "effect/Effect";
import {
  MigrationError,
  MigrationHistoryConflictError,
  type MigrationRecord,
  type SqlExecutor,
} from "./Format.ts";
import { classifyTable, tableColumns } from "./Introspect.ts";
import {
  bookkeepingColumns,
  quoteIdentifier,
  scalarText,
  sqlLiteral,
  timestampPrefixMillis,
} from "./Utils.ts";

/**
 * A row of applied history harvested from a foreign migration tool's table,
 * normalized for insertion into `__alchemy_migrations`.
 */
export interface ConvertedRow {
  name: string;
  hash: string | undefined;
  createdAtMillis: number | undefined;
  appliedAt: string | undefined;
}

export interface ForeignHistory {
  /** Which tool's bookkeeping this history came from. */
  tool: "drizzle" | "prisma" | "wrangler" | "legacy-alchemy";
  /** Display name of the source table (schema-qualified where relevant). */
  source: string;
  rows: ConvertedRow[];
}

/**
 * Normalize a timestamp-ish column value for re-insertion as a SQL
 * literal. Drivers differ: pg hands back JS Dates (whose default
 * stringification pg itself cannot parse — "GMT-0700 (…)"), sqlite hands
 * back strings.
 */
export const toTimestampString = (value: unknown): string | undefined =>
  value === null || value === undefined
    ? undefined
    : value instanceof Date
      ? value.toISOString()
      : scalarText(value);

const qualify = (table: string, dialect: SqlExecutor["dialect"], schema?: string) =>
  schema
    ? `${quoteIdentifier(schema, dialect)}.${quoteIdentifier(table, dialect)}`
    : quoteIdentifier(table, dialect);

/** Where a drizzle journal to adopt lives, when it isn't at drizzle's default location. */
export interface DrizzleSourceOptions {
  /** drizzle's `migrationsSchema` (PostgreSQL and T-SQL). */
  schema?: string;
  /**
   * drizzle's `migrationsTable` (PostgreSQL, T-SQL, MySQL, and SQLite;
   * drizzle does not support GoogleSQL or Cloud Spanner).
   */
  table?: string;
}

/**
 * The migration tool whose journal to adopt. A source without a `tool` is
 * drizzle, so `Drizzle.MigrationInput` can narrow `source` to
 * `DrizzleSourceOptions` without repeating `tool: "drizzle"`.
 */
export type MigrationSource =
  | ({ tool?: "drizzle" } & DrizzleSourceOptions)
  | { tool: "prisma" }
  | { tool: "wrangler" };

const isDrizzleSource = (
  source: MigrationSource,
): source is { tool?: "drizzle" } & DrizzleSourceOptions =>
  source.tool === undefined || source.tool === "drizzle";

/** Dialects where drizzle keeps its journal in a schema of its own. */
const hasDrizzleJournalSchema = (dialect: SqlExecutor["dialect"]) =>
  dialect === "postgres" || dialect === "tsql";

/**
 * Reject a migration source whose names are blank, before any SQL runs.
 * Valid names are kept exactly as given, since quoted identifiers are
 * case-sensitive.
 */
export const validateMigrationSourceNames = (
  source: MigrationSource | undefined,
): Effect.Effect<void, MigrationError> =>
  Effect.gen(function* () {
    if (source === undefined || !isDrizzleSource(source)) return;
    if (source.schema !== undefined && source.schema.trim().length === 0) {
      return yield* new MigrationError({
        message: "`source.schema` must name the schema holding the drizzle journal; it is blank.",
      });
    }
    if (source.table !== undefined && source.table.trim().length === 0) {
      return yield* new MigrationError({
        message: "`source.table` must name the drizzle journal table; it is blank.",
      });
    }
  });

/**
 * Reject a migration source that cannot name a journal on this target,
 * before any SQL runs: blank drizzle names; a drizzle source on Cloud
 * Spanner/GoogleSQL, which drizzle does not support; a drizzle `schema` on
 * a dialect where drizzle has no journal schema (anything but PostgreSQL
 * and T-SQL); a Prisma source on Cloud Spanner/GoogleSQL; or a wrangler
 * source on anything but SQLite.
 */
export const validateMigrationSource = (
  dialect: SqlExecutor["dialect"],
  source: MigrationSource | undefined,
  migrationTableId?: SqlExecutor["migrationTableId"],
): Effect.Effect<void, MigrationError> =>
  Effect.gen(function* () {
    yield* validateMigrationSourceNames(source);
    if (source === undefined) return;
    if (isDrizzleSource(source)) {
      if (migrationTableId === "spanner") {
        return yield* new MigrationError({
          message:
            "Drizzle does not support Cloud Spanner, so a drizzle migration source cannot be used on Spanner. " +
            "Remove `source` to adopt history from another source or start fresh.",
        });
      }
      if (dialect === "googlesql") {
        return yield* new MigrationError({
          message:
            "Drizzle does not support Cloud Spanner, so a drizzle migration source cannot be used on GoogleSQL.",
        });
      }
      if (source.schema !== undefined && !hasDrizzleJournalSchema(dialect)) {
        return yield* new MigrationError({
          message:
            "`source.schema` only applies to dialects where drizzle keeps its journal in a schema " +
            `(PostgreSQL and T-SQL), not ${dialect}. Use \`source.table\` to name a custom drizzle journal table.`,
        });
      }
      return;
    }
    if (source.tool === "prisma") {
      if (migrationTableId === "spanner" || dialect === "googlesql") {
        return yield* new MigrationError({
          message:
            "Prisma does not support Cloud Spanner, so a prisma migration source cannot be used here.",
        });
      }
      return;
    }
    if (source.tool === "wrangler") {
      if (dialect !== "sqlite") {
        return yield* new MigrationError({
          message: `Wrangler migrations only apply to SQLite, not ${dialect}.`,
        });
      }
      return;
    }
    return yield* new MigrationError({
      message: `Unknown migration source tool "${String((source as { tool?: unknown }).tool)}".`,
    });
  });

/**
 * The schema Alchemy's own table lives in: the executor's
 * `defaultSchema`, else the connection's current schema.
 */
const destinationSchema = (executor: SqlExecutor) =>
  executor.defaultSchema !== undefined && executor.defaultSchema !== ""
    ? Effect.succeed<string | undefined>(executor.defaultSchema)
    : executor
        .query(
          executor.dialect === "tsql"
            ? "SELECT SCHEMA_NAME() AS [schema];"
            : "SELECT current_schema() AS schema;",
        )
        .pipe(
          Effect.map((rows) => {
            const schema = rows[0]?.schema;
            return schema === null || schema === undefined ? undefined : scalarText(schema);
          }),
        );

const findDrizzleHistory = (options: {
  executor: SqlExecutor;
  table: string;
  records: ReadonlyArray<MigrationRecord>;
  source: DrizzleSourceOptions;
}): Effect.Effect<ForeignHistory | undefined, MigrationError> =>
  Effect.gen(function* () {
    const { executor, table, records, source } = options;
    const dialect = executor.dialect;
    const supportsSchema = hasDrizzleJournalSchema(dialect);
    const sourceSchema = supportsSchema ? (source.schema ?? "drizzle") : undefined;
    const sourceTable = source.table ?? "__drizzle_migrations";
    const sameTable =
      sourceTable === table &&
      (!supportsSchema || sourceSchema === (yield* destinationSchema(executor)));
    if (sameTable) return undefined;
    const columns = yield* tableColumns(executor, sourceTable, sourceSchema);
    const drizzleShape = classifyTable(columns);
    const sourceName = sourceSchema ? `${sourceSchema}.${sourceTable}` : sourceTable;
    if (drizzleShape === "drizzle-v0") {
      return {
        tool: "drizzle" as const,
        source: sourceName,
        rows: yield* readDrizzleV0Rows({
          executor,
          from: qualify(sourceTable, dialect, sourceSchema),
          records,
        }),
      };
    }
    if (drizzleShape === "drizzle-shaped") {
      const rows = yield* executor.query(
        `SELECT hash, created_at, name, applied_at FROM ${qualify(sourceTable, dialect, sourceSchema)} ORDER BY id;`,
      );
      const unnamed = rows.filter((row) => row.name === null || row.name === undefined).length;
      if (unnamed > 0) {
        return yield* new MigrationError({
          message:
            `Drizzle journal "${sourceName}" has ${unnamed} row(s) with no migration name, so it is not a valid drizzle journal. ` +
            "Check `source.schema` and `source.table`.",
        });
      }
      return {
        tool: "drizzle" as const,
        source: sourceName,
        rows: rows.map((row) => ({
          name: String(row.name),
          hash: row.hash === null || row.hash === undefined ? undefined : scalarText(row.hash),
          createdAtMillis:
            row.created_at === null || row.created_at === undefined
              ? undefined
              : Number(row.created_at),
          appliedAt: toTimestampString(row.applied_at),
        })),
      };
    }
    return yield* new MigrationError({
      message:
        drizzleShape === "absent"
          ? `Configured drizzle journal "${sourceName}" does not exist, so its history cannot be adopted. ` +
            "Check `source.schema` and `source.table`, or remove `source` to look for a journal at drizzle's default location."
          : `Configured drizzle journal "${sourceName}" has an unrecognized column layout, so it is not a drizzle journal. ` +
            "Check `source.schema` and `source.table`.",
    });
  });

const findPrismaHistory = (options: {
  executor: SqlExecutor;
  table: string;
  explicit: boolean;
}): Effect.Effect<ForeignHistory | undefined, MigrationError> =>
  Effect.gen(function* () {
    const { executor, table, explicit } = options;
    const dialect = executor.dialect;
    if (table === "_prisma_migrations") return undefined;
    const columns = yield* tableColumns(executor, "_prisma_migrations");
    const names = new Set(columns.map((c) => c.name));
    if (!(names.has("migration_name") && names.has("checksum"))) {
      if (explicit) {
        return yield* new MigrationError({
          message:
            columns.length === 0
              ? `Configured prisma journal "_prisma_migrations" does not exist, so its history cannot be adopted.`
              : `Configured prisma journal "_prisma_migrations" has an unrecognized column layout, so it is not a prisma journal.`,
        });
      }
      return undefined;
    }
    const rows = yield* executor.query(
      `SELECT migration_name, checksum, started_at, finished_at, rolled_back_at FROM ${quoteIdentifier("_prisma_migrations", dialect)};`,
    );
    const failed = rows.filter(
      (row) =>
        (row.finished_at === null || row.finished_at === undefined) &&
        (row.rolled_back_at === null || row.rolled_back_at === undefined),
    );
    if (failed.length > 0) {
      return yield* new MigrationError({
        message:
          `_prisma_migrations records ${failed.length} failed migration(s) ` +
          `(${failed.map((r) => String(r.migration_name)).join(", ")}). ` +
          `Repair them with "prisma migrate resolve" before migrating this ` +
          `database's bookkeeping to Alchemy.`,
      });
    }
    return {
      tool: "prisma" as const,
      source: "_prisma_migrations",
      rows: rows
        .filter(
          (row) =>
            row.finished_at !== null &&
            row.finished_at !== undefined &&
            (row.rolled_back_at === null || row.rolled_back_at === undefined),
        )
        .map((row) => ({
          name: String(row.migration_name),
          hash:
            row.checksum === null || row.checksum === undefined
              ? undefined
              : scalarText(row.checksum),
          createdAtMillis: timestampPrefixMillis(String(row.migration_name)),
          appliedAt: toTimestampString(row.finished_at),
        })),
    };
  });

const findWranglerHistory = (options: {
  executor: SqlExecutor;
  table: string;
  explicit: boolean;
}): Effect.Effect<ForeignHistory | undefined, MigrationError> =>
  Effect.gen(function* () {
    const { executor, table, explicit } = options;
    const dialect = executor.dialect;
    if (dialect !== "sqlite" || table === "d1_migrations") return undefined;
    const shape = classifyTable(yield* tableColumns(executor, "d1_migrations"));
    if (shape === "wrangler" || shape === "legacy-alchemy" || shape === "legacy-2col") {
      const nameExpr = shape === "legacy-2col" ? "id" : "name";
      const rows = yield* executor.query(
        `SELECT ${nameExpr} AS name, applied_at FROM ${quoteIdentifier("d1_migrations", dialect)} ORDER BY id;`,
      );
      return {
        tool: shape === "wrangler" ? ("wrangler" as const) : ("legacy-alchemy" as const),
        source: "d1_migrations",
        rows: rows
          .filter((row) => row.name !== null && row.name !== undefined)
          .map((row) => ({
            name: String(row.name),
            hash: undefined,
            createdAtMillis: timestampPrefixMillis(String(row.name)),
            appliedAt: toTimestampString(row.applied_at),
          })),
      };
    }
    if (explicit) {
      return yield* new MigrationError({
        message:
          shape === "absent"
            ? `Configured wrangler journal "d1_migrations" does not exist, so its history cannot be adopted.`
            : `Configured wrangler journal "d1_migrations" has an unrecognized column layout, so it is not a wrangler journal.`,
      });
    }
    return undefined;
  });

/**
 * Discover applied-migration history left behind by the tool a user is
 * migrating FROM — drizzle-kit, Prisma, or wrangler — so it can be copied
 * into Alchemy's own table once. This is a ONE-WAY migration: the foreign
 * table is read but never written or dropped (it is simply frozen), and
 * from that point on Alchemy's table is the only bookkeeping.
 *
 * Sources probed, most-specific first:
 * - drizzle: `__drizzle_migrations` (in the `drizzle` schema on Postgres
 *   and T-SQL) — drizzle's columns are Alchemy's columns, so rows copy
 *   verbatim. A drizzle-orm 0.x table records no name: each row is matched
 *   to a local record as drizzle-orm 1.0 upgrades that table (see
 *   `readDrizzleV0Rows`). A `source` of `{ schema?, table? }` (or
 *   `{ tool: "drizzle", schema?, table? }`) names a journal drizzle kept
 *   elsewhere (its `migrationsSchema` / `migrationsTable`); then only that
 *   journal is read, and a missing or incompatible one fails with
 *   `MigrationError` instead of falling back to the default location,
 *   Prisma, or wrangler. Drizzle does not support Cloud Spanner, so a
 *   drizzle source is rejected there. A journal that is the resolved
 *   Alchemy table itself is not foreign: it is adopted in place, and when
 *   that table does not exist yet it is created and the migrations are
 *   applied (fresh bootstrap).
 * - prisma: `_prisma_migrations` — `migration_name`/`checksum` map to
 *   `name`/`hash` (both are sha256 of `migration.sql`). A failed migration
 *   (`finished_at IS NULL`, not rolled back) aborts the conversion: it must
 *   be repaired with `prisma migrate resolve` first. Rolled-back rows are
 *   skipped.
 * - wrangler (sqlite): `d1_migrations` in wrangler's shape — names carry
 *   over; hashes backfill from local records.
 *
 * When `source` is omitted, all three are probed in that order, except that
 * a destination table named `__drizzle_migrations` is treated as the
 * drizzle journal itself. When `source` is set, only the selected tool is
 * considered and a missing or incompatible journal fails with
 * `MigrationError`.
 */
export const findForeignHistory = (options: {
  executor: SqlExecutor;
  /** The resolved Alchemy table — a source with this name is not foreign. */
  table: string;
  /** The local records, which name a drizzle-orm 0.x table's rows. */
  records: ReadonlyArray<MigrationRecord>;
  /** Adopt from this tool's journal instead of auto-detecting. */
  source?: MigrationSource;
}): Effect.Effect<ForeignHistory | undefined, MigrationError> =>
  Effect.gen(function* () {
    const { executor, table, records, source } = options;
    yield* validateMigrationSource(executor.dialect, source, executor.migrationTableId);
    const dialect = executor.dialect;

    if (source !== undefined) {
      if (isDrizzleSource(source)) {
        return yield* findDrizzleHistory({ executor, table, records, source });
      }
      if (source.tool === "prisma") {
        return yield* findPrismaHistory({ executor, table, explicit: true });
      }
      if (source.tool === "wrangler") {
        return yield* findWranglerHistory({ executor, table, explicit: true });
      }
      return yield* new MigrationError({
        message: `Unknown migration source tool "${String((source as { tool?: unknown }).tool)}".`,
      });
    }

    // drizzle
    const drizzleSchema = hasDrizzleJournalSchema(dialect) ? "drizzle" : undefined;
    if (table !== "__drizzle_migrations") {
      const columns = yield* tableColumns(executor, "__drizzle_migrations", drizzleSchema);
      const drizzleShape = classifyTable(columns);
      const sourceName = drizzleSchema
        ? `${drizzleSchema}.__drizzle_migrations`
        : "__drizzle_migrations";
      if (drizzleShape === "drizzle-v0") {
        return {
          tool: "drizzle" as const,
          source: sourceName,
          rows: yield* readDrizzleV0Rows({
            executor,
            from: qualify("__drizzle_migrations", dialect, drizzleSchema),
            records,
          }),
        };
      }
      if (drizzleShape === "drizzle-shaped") {
        const rows = yield* executor.query(
          `SELECT hash, created_at, name, applied_at FROM ${qualify("__drizzle_migrations", dialect, drizzleSchema)} ORDER BY id;`,
        );
        const unnamed = rows.filter((row) => row.name === null || row.name === undefined).length;
        if (unnamed > 0) {
          return yield* new MigrationError({
            message: `Drizzle journal "${sourceName}" has ${unnamed} row(s) with no migration name, so it is not a valid drizzle journal.`,
          });
        }
        return {
          tool: "drizzle" as const,
          source: sourceName,
          rows: rows.map((row) => ({
            name: String(row.name),
            hash: row.hash === null || row.hash === undefined ? undefined : scalarText(row.hash),
            createdAtMillis:
              row.created_at === null || row.created_at === undefined
                ? undefined
                : Number(row.created_at),
            appliedAt: toTimestampString(row.applied_at),
          })),
        };
      }
    }

    // prisma
    const prisma = yield* findPrismaHistory({ executor, table, explicit: false });
    if (prisma !== undefined) return prisma;

    // wrangler / pre-registry Alchemy on D1 (which shared the
    // d1_migrations name — covers state-lost adoption of old deploys)
    const wrangler = yield* findWranglerHistory({ executor, table, explicit: false });
    if (wrangler !== undefined) return wrangler;

    return undefined;
  });

/**
 * Read a drizzle-orm 0.x history table (`id`, `hash`, `created_at`, no
 * name) and name each row by the rule drizzle-orm 1.0 uses when it upgrades
 * that table (`up-migrations/sqlite.ts`, `upToV1`): `created_at` truncated
 * to the second picks the local record with that timestamp; several share
 * it, the hash decides; none has it, the hash alone does. A row nothing
 * matches is labelled `[id: <id>, created_at: <created_at>]`, so `matchForeignRows`
 * reports it as history this checkout doesn't have.
 */
export const readDrizzleV0Rows = (options: {
  executor: SqlExecutor;
  /** The table, already quoted (and schema-qualified where relevant). */
  from: string;
  records: ReadonlyArray<MigrationRecord>;
}): Effect.Effect<ConvertedRow[], MigrationError> =>
  Effect.gen(function* () {
    const { executor, from, records } = options;
    const rows = yield* executor.query(`SELECT id, hash, created_at FROM ${from} ORDER BY id;`);
    const bySecond = new Map<number, MigrationRecord[]>();
    for (const record of records) {
      if (record.createdAtMillis === undefined) continue;
      bySecond.set(record.createdAtMillis, [
        ...(bySecond.get(record.createdAtMillis) ?? []),
        record,
      ]);
    }
    return rows.map((row) => {
      const hash = row.hash === null || row.hash === undefined ? undefined : scalarText(row.hash);
      const createdAt =
        row.created_at === null || row.created_at === undefined
          ? undefined
          : Number(scalarText(row.created_at));
      const candidates =
        createdAt === undefined ? undefined : bySecond.get(Math.floor(createdAt / 1000) * 1000);
      const record =
        candidates?.length === 1
          ? candidates[0]
          : (candidates ?? records).find((r) => hash !== undefined && r.hash === hash);
      return {
        name: record?.name ?? `[id: ${scalarText(row.id)}, created_at: ${createdAt ?? "null"}]`,
        hash,
        createdAtMillis: createdAt,
        appliedAt: undefined,
      };
    });
  });

/**
 * Validate foreign history against the local migrations directory and fill
 * in missing hashes. Every foreign row must match a local record by name
 * (or by the `<dir>/migration.sql` ⇄ `<dir>` aliasing between flat and
 * directory layouts) — an unmatched row means migrations were applied that
 * this checkout does not have.
 *
 * A row that names a file (wrangler's, or pre-registry Alchemy's) also
 * matches the record `drizzle-kit up` made of that file (see
 * {@link renamedByDrizzleKitUp}), taking that record's name.
 */
export const matchForeignRows = (options: {
  history: ForeignHistory;
  records: ReadonlyArray<MigrationRecord>;
}): Effect.Effect<ConvertedRow[], MigrationHistoryConflictError> =>
  Effect.gen(function* () {
    const { history, records } = options;
    const byName = new Map(records.map((r) => [r.name, r]));
    const byAlias = new Map(
      records.flatMap((r) => [
        [`${r.name}/migration.sql`, r] as const,
        [r.name.replace(/\/migration\.sql$/, ""), r] as const,
      ]),
    );
    const direct = history.rows.map((row) => byName.get(row.name) ?? byAlias.get(row.name));
    const renamed =
      history.tool === "wrangler" || history.tool === "legacy-alchemy"
        ? renamedByDrizzleKitUp(
            history.rows.filter((_, i) => direct[i] === undefined),
            records.filter((record) => !direct.includes(record)),
          )
        : new Map<ConvertedRow, MigrationRecord>();
    const matched: ConvertedRow[] = [];
    const unmatched: string[] = [];
    for (const [i, row] of history.rows.entries()) {
      const record = direct[i];
      const renamedTo = renamed.get(row);
      if (record) {
        matched.push({
          ...row,
          hash: row.hash ?? record.hash,
          createdAtMillis: row.createdAtMillis ?? record.createdAtMillis,
        });
      } else if (renamedTo) {
        matched.push({
          ...row,
          name: renamedTo.name,
          hash: renamedTo.hash,
          createdAtMillis: row.createdAtMillis ?? renamedTo.createdAtMillis,
        });
      } else {
        unmatched.push(row.name);
      }
    }
    if (unmatched.length > 0) {
      return yield* new MigrationHistoryConflictError({
        table: history.source,
        unmatched,
        message:
          `While migrating ${history.tool} bookkeeping (${history.source}) to ` +
          `Alchemy, ${unmatched.length} recorded migration(s) match no local ` +
          `file: ${unmatched.join(", ")}. Migrations were applied to this ` +
          `database that are missing from the local environment.`,
      });
    }
    return matched;
  });

/**
 * Pair rows that name files with the records `drizzle-kit up` made of them.
 * drizzle-kit 1.0 moves a flat `<idx>_<rest>.sql` to
 * `<when>_<rest>/migration.sql`, its contents byte for byte and in the same
 * order (`planFoldersV3` and `applyFoldersV3` in drizzle-kit's CLI), while
 * wrangler's `d1_migrations` (and pre-registry Alchemy's) keeps the old file
 * names, applied in name order. So the unmatched rows, in the order they
 * were applied, pair with the unmatched renamed records, in timestamp
 * order, one for one: the n-th row with the n-th record, which must share
 * its `<rest>`. The records after the last pair are pending. Any pair that
 * disagrees pairs nothing, so a row is never matched by a guess.
 */
const renamedByDrizzleKitUp = (
  rows: ReadonlyArray<ConvertedRow>,
  records: ReadonlyArray<MigrationRecord>,
): Map<ConvertedRow, MigrationRecord> => {
  const restOfRow = (row: ConvertedRow) => /^\d+_(.+)\.sql$/.exec(row.name)?.[1];
  const restOfRecord = (record: MigrationRecord) => /^\d{14}_(.+)$/.exec(record.name)?.[1];
  const renamed = records
    .filter((record) => restOfRecord(record) !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
  const paired = new Map<ConvertedRow, MigrationRecord>();
  for (const [i, row] of rows.entries()) {
    const record = renamed[i];
    const rest = restOfRow(row);
    if (record === undefined || rest === undefined || rest !== restOfRecord(record)) {
      return new Map();
    }
    paired.set(row, record);
  }
  return paired;
};

/** Render an INSERT for a converted history row into Alchemy's table. */
export const convertedRowInsertSql = (
  table: string,
  dialect: SqlExecutor["dialect"],
  row: ConvertedRow,
): string =>
  `INSERT INTO ${quoteIdentifier(table, dialect)} (${bookkeepingColumns(dialect, "hash", "created_at", "name", "applied_at")}) VALUES (${sqlLiteral(row.hash ?? "", dialect)}, ${sqlLiteral(row.createdAtMillis ?? null, dialect)}, ${sqlLiteral(row.name, dialect)}, ${sqlLiteral(row.appliedAt ?? null, dialect)});`;
