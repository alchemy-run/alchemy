import {
  applyMigrations,
  findForeignHistory,
  MigrationError,
  readMigrationRecords,
  type MigrationDialect,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const fixturesDir = new URL("./fixtures/drizzle-v1", import.meta.url).pathname;
const describe = layer(NodeServices.layer);

type FakeTable = {
  columns: ReadonlyArray<{ name: string; type: string }>;
  rows?: ReadonlyArray<Record<string, unknown>>;
};

const unquote = (value: string) => value.replace(/^[["`]|[\]"`]$/g, "");

const parseQualified = (raw: string) => {
  const parts = raw
    .trim()
    .replace(/;$/, "")
    .split(".")
    .map((part) => unquote(part.trim()));
  return parts.length === 2
    ? { schema: parts[0]!, table: parts[1]! }
    : { schema: undefined, table: parts[0]! };
};

const defaultSchemaOf = (dialect: MigrationDialect) =>
  dialect === "tsql"
    ? "dbo"
    : dialect === "mysql"
      ? "app"
      : dialect === "googlesql"
        ? ""
        : "public";

/**
 * A dialect-aware fake executor for the journal-discovery queries. T-SQL
 * rejects `AS schema` (a reserved word) the way SQL Server does, so the
 * destination-schema probe must quote the alias or name it `schema_name`.
 */
const makeFakeExecutor = (options: {
  dialect: MigrationDialect;
  defaultSchema?: string;
  migrationTableId?: "uuid" | "spanner";
  schemaName?: string;
  tables?: Record<string, FakeTable>;
}) => {
  const statements: string[] = [];
  const tables = options.tables ?? {};
  const defaultSchema = options.defaultSchema ?? defaultSchemaOf(options.dialect);
  const schemaName = options.schemaName ?? defaultSchema;
  const lookup = (table: string, schema?: string) => {
    const keys = [
      schema === undefined ? undefined : `${schema}.${table}`,
      `${defaultSchema}.${table}`,
      table,
    ].filter((key): key is string => key !== undefined);
    for (const key of keys) {
      if (tables[key] !== undefined) return tables[key];
    }
    return undefined;
  };
  const query = (sql: string) =>
    Effect.gen(function* () {
      statements.push(sql);
      if (options.dialect === "tsql" && /\bAS\s+schema\b/i.test(sql)) {
        return yield* new MigrationError({
          message: "Incorrect syntax near the keyword 'schema'.",
        });
      }
      if (/^\s*SELECT\s+(?:SCHEMA_NAME\(\)|current_schema\(\))/i.test(sql)) {
        const alias = sql.match(/\bAS\s+(\[[^\]]+\]|"[^"]+"|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)/i);
        const key = alias ? unquote(alias[1]!) : "schema";
        return [{ [key]: schemaName }];
      }
      if (/INFORMATION_SCHEMA\.COLUMNS/i.test(sql)) {
        const tableMatch = sql.match(/TABLE_NAME\s*=\s*(?:N)?'((?:[^']|'')*)'/i);
        const table = tableMatch?.[1]?.replaceAll("''", "'") ?? "";
        const schemaMatch = sql.match(/TABLE_SCHEMA\s*=\s*(?:N)?'((?:[^']|'')*)'/i);
        const schema = schemaMatch?.[1]?.replaceAll("''", "'") ?? defaultSchema;
        return (lookup(table, schema)?.columns ?? []).map((column) => ({
          name: column.name,
          type: column.type,
        }));
      }
      const drizzleV1 = sql.match(
        /SELECT\s+hash,\s*created_at,\s*name,\s*applied_at\s+FROM\s+(.+?)\s+ORDER BY id/i,
      );
      if (drizzleV1) {
        const { schema, table } = parseQualified(drizzleV1[1]!);
        return [...(lookup(table, schema)?.rows ?? [])];
      }
      const drizzleV0 = sql.match(
        /SELECT\s+id,\s*hash,\s*created_at\s+FROM\s+(.+?)\s+ORDER BY id/i,
      );
      if (drizzleV0) {
        const { schema, table } = parseQualified(drizzleV0[1]!);
        return [...(lookup(table, schema)?.rows ?? [])];
      }
      return yield* new MigrationError({ message: `unexpected query: ${sql}` });
    });
  const executor: SqlExecutor = {
    dialect: options.dialect,
    ...(options.migrationTableId === undefined
      ? {}
      : { migrationTableId: options.migrationTableId }),
    ...(options.defaultSchema === undefined ? {} : { defaultSchema: options.defaultSchema }),
    query: (sql) => query(sql),
    batch: (batch) => {
      statements.push(...batch);
      return Effect.void;
    },
  };
  return { executor, statements };
};

const drizzleColumns = [
  { name: "id", type: "INT" },
  { name: "hash", type: "TEXT" },
  { name: "created_at", type: "BIGINT" },
  { name: "name", type: "TEXT" },
  { name: "applied_at", type: "TIMESTAMP" },
];

const drizzleRows = [
  {
    hash: "hash-init",
    created_at: 1704067200000,
    name: "20240101000000_init",
    applied_at: null,
  },
  {
    hash: "hash-posts",
    created_at: 1704153600000,
    name: "20240102000000_add_posts",
    applied_at: null,
  },
];

const journalTable = (): FakeTable => ({ columns: drizzleColumns, rows: drizzleRows });

describe("drizzle journal discovery on T-SQL", (it) => {
  it.effect(
    "finds the default drizzle journal on T-SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "tsql",
          tables: { "drizzle.__drizzle_migrations": journalTable() },
        });

        const history = yield* findForeignHistory({
          executor: fake.executor,
          table: "__alchemy_migrations",
          records,
        });

        expect(history?.tool).toBe("drizzle");
        expect(history?.source).toBe("drizzle.__drizzle_migrations");
        expect(history?.rows.map((row) => row.name)).toEqual([
          "20240101000000_init",
          "20240102000000_add_posts",
        ]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "treats a source.table that is the destination table in the same schema as in place",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "tsql",
          tables: { "dbo.custom_journal": journalTable() },
        });

        const history = yield* findForeignHistory({
          executor: fake.executor,
          table: "custom_journal",
          records,
          source: { tool: "drizzle", schema: "dbo", table: "custom_journal" },
        });

        expect(history).toBeUndefined();
        expect(fake.statements.length).toBeGreaterThan(0);
        expect(fake.statements.every((sql) => /SCHEMA_NAME\(\)/i.test(sql))).toBe(true);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "finds a custom drizzle schema and table",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "tsql",
          tables: { "app_migrations.custom_journal": journalTable() },
        });

        const history = yield* findForeignHistory({
          executor: fake.executor,
          table: "__alchemy_migrations",
          records,
          source: { schema: "app_migrations", table: "custom_journal" },
        });

        expect(history?.tool).toBe("drizzle");
        expect(history?.source).toBe("app_migrations.custom_journal");
        expect(history?.rows.map((row) => row.name)).toEqual([
          "20240101000000_init",
          "20240102000000_add_posts",
        ]);
      }),
    { tags: ["unit", "local"] },
  );
});

describe("drizzle journal discovery on MySQL", (it) => {
  it.effect(
    "finds a custom source.table journal",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "mysql",
          tables: { "app.custom_journal": journalTable() },
        });

        const history = yield* findForeignHistory({
          executor: fake.executor,
          table: "__alchemy_migrations",
          records,
          source: { table: "custom_journal" },
        });

        expect(history?.tool).toBe("drizzle");
        expect(history?.source).toBe("custom_journal");
        expect(history?.rows.map((row) => row.name)).toEqual([
          "20240101000000_init",
          "20240102000000_add_posts",
        ]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails when the configured source.table journal is missing",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({ dialect: "mysql" });

        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "drizzle", table: "missing_journal" },
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("missing_journal");
        }
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "fails when the configured source.table journal has an incompatible layout",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "mysql",
          tables: {
            "app.custom_journal": {
              columns: [
                { name: "id", type: "INT" },
                { name: "hash", type: "TEXT" },
                { name: "note", type: "TEXT" },
              ],
            },
          },
        });

        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "drizzle", table: "custom_journal" },
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toMatch(
            /unrecognized column layout|not a drizzle journal/,
          );
        }
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a drizzle source.schema before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({ dialect: "mysql" });

        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "drizzle", schema: "custom" },
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "treats table === source.table as in place without running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "mysql",
          tables: { "app.custom_journal": journalTable() },
        });

        const history = yield* findForeignHistory({
          executor: fake.executor,
          table: "custom_journal",
          records,
          source: { tool: "drizzle", table: "custom_journal" },
        });

        expect(history).toBeUndefined();
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  for (const blank of [
    { source: { tool: "drizzle", schema: "" } },
    { source: { tool: "drizzle", schema: "   " } },
    { source: { tool: "drizzle", table: "" } },
    { source: { tool: "drizzle", table: "  " } },
    { source: { schema: "" } },
    { source: { schema: "   " } },
    { source: { table: "" } },
    { source: { table: "  " } },
  ] as const) {
    it.effect(
      `rejects ${JSON.stringify(blank)} before running any SQL`,
      () =>
        Effect.gen(function* () {
          const records = yield* readMigrationRecords(fixturesDir);
          const fake = makeFakeExecutor({ dialect: "mysql" });

          const result = yield* Effect.result(
            findForeignHistory({
              executor: fake.executor,
              table: "__alchemy_migrations",
              records,
              ...blank,
            }),
          );

          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("MigrationError");
          }
          expect(fake.statements).toEqual([]);
        }),
      { tags: ["unit", "local"] },
    );
  }
});

describe("drizzle journal discovery on GoogleSQL and Spanner", (it) => {
  it.effect(
    "rejects a drizzle source.schema on GoogleSQL before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({ dialect: "googlesql" });

        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "drizzle", schema: "custom" },
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message.toLowerCase()).toContain("spanner");
          expect(result.failure.message).not.toContain("Use `source.table`");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a drizzle source.table on GoogleSQL before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "googlesql",
          tables: { custom_journal: journalTable() },
        });

        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "drizzle", table: "custom_journal" },
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a drizzle source.table on GoogleSQL in applyMigrations before running any SQL",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeExecutor({
          dialect: "googlesql",
          tables: { custom_journal: journalTable() },
        });

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "__alchemy_migrations",
              source: { tool: "drizzle", table: "custom_journal" },
            },
            executor: fake.executor,
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  for (const blank of [
    { source: { tool: "drizzle", schema: "" } },
    { source: { tool: "drizzle", schema: "   " } },
    { source: { tool: "drizzle", table: "" } },
    { source: { tool: "drizzle", table: "  " } },
    { source: { schema: "" } },
    { source: { schema: "   " } },
    { source: { table: "" } },
    { source: { table: "  " } },
  ] as const) {
    it.effect(
      `rejects ${JSON.stringify(blank)} on GoogleSQL before running any SQL`,
      () =>
        Effect.gen(function* () {
          const records = yield* readMigrationRecords(fixturesDir);
          const fake = makeFakeExecutor({ dialect: "googlesql" });

          const result = yield* Effect.result(
            findForeignHistory({
              executor: fake.executor,
              table: "__alchemy_migrations",
              records,
              ...blank,
            }),
          );

          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("MigrationError");
          }
          expect(fake.statements).toEqual([]);
        }),
      { tags: ["unit", "local"] },
    );
  }

  it.effect(
    "rejects explicit drizzle options on Spanner PostgreSQL before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        for (const options of [
          { source: { tool: "drizzle", schema: "app_migrations" } },
          { source: { tool: "drizzle", table: "custom_journal" } },
          { source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" } },
        ] as const) {
          const fake = makeFakeExecutor({
            dialect: "postgres",
            migrationTableId: "spanner",
            defaultSchema: "public",
          });

          const result = yield* Effect.result(
            findForeignHistory({
              executor: fake.executor,
              table: "alchemy_migrations",
              records,
              ...options,
            }),
          );

          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure._tag).toBe("MigrationError");
            expect(result.failure.message.toLowerCase()).toContain("spanner");
          }
          expect(fake.statements).toEqual([]);
        }
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects explicit drizzle options on Spanner PostgreSQL in applyMigrations before running any SQL",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeExecutor({
          dialect: "postgres",
          migrationTableId: "spanner",
          defaultSchema: "public",
        });

        const result = yield* Effect.result(
          applyMigrations({
            resolved: {
              dir: fixturesDir,
              table: "alchemy_migrations",
              source: { tool: "drizzle", schema: "app_migrations", table: "custom_journal" },
            },
            executor: fake.executor,
          }),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message.toLowerCase()).toContain("spanner");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "does not reject Spanner PostgreSQL when no drizzle options are given",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({
          dialect: "postgres",
          migrationTableId: "spanner",
          defaultSchema: "public",
        });

        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "alchemy_migrations",
            records,
          }),
        );

        expect(Result.isSuccess(result)).toBe(true);
        if (Result.isSuccess(result)) {
          expect(result.success).toBeUndefined();
        }
      }),
    { tags: ["unit", "local"] },
  );
});

describe("explicit prisma and wrangler sources", (it) => {
  it.effect(
    "rejects a wrangler source on non-SQLite before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({ dialect: "mysql" });
        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "wrangler" },
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("SQLite");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects a prisma source on GoogleSQL before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({ dialect: "googlesql" });
        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "prisma" },
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message.toLowerCase()).toContain("spanner");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "rejects an unknown runtime source tool before running any SQL",
    () =>
      Effect.gen(function* () {
        const records = yield* readMigrationRecords(fixturesDir);
        const fake = makeFakeExecutor({ dialect: "sqlite" });
        const result = yield* Effect.result(
          findForeignHistory({
            executor: fake.executor,
            table: "__alchemy_migrations",
            records,
            source: { tool: "unknown" } as never,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("MigrationError");
          expect(result.failure.message).toContain("Unknown migration source tool");
        }
        expect(fake.statements).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );
});
