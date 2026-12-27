import type { DrizzleSourceOptions } from "@alchemy.run/sql/Migrations";

/**
 * A migrations input that adopts an existing Drizzle journal.
 *
 * Pass it as a database resource's `migrations` prop:
 *
 * ```typescript
 * const migrations: Drizzle.MigrationInput = {
 *   dir: "./drizzle",
 *   table: "__alchemy_migrations",
 *   source: {
 *     tool: "drizzle",
 *     schema: "app_migrations",
 *     table: "custom_journal",
 *   },
 * };
 * ```
 */
export type MigrationInput = {
  /** Directory containing the migration files. */
  dir: string;
  /** Override the applied-migrations table name. */
  table?: string;
  /** The Drizzle journal to adopt. */
  source: { tool: "drizzle" } & DrizzleSourceOptions;
};
