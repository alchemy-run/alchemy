import * as Effect from "effect/Effect";
import { MigrationError, type MigrationRecord } from "./Format.ts";
import { scanSqlScript, type ScannedStatement } from "./Script.ts";

const keywordOf = (statement: ScannedStatement | undefined) =>
  /^\s*(BEGIN|COMMIT|CANCEL|USE)\b/i.exec(statement?.code ?? "")?.[1]?.toUpperCase();

/**
 * A SurrealQL migration with the statements that commit together with its
 * history row. A file wrapped in its own `BEGIN` … `COMMIT` loses the wrapper,
 * since the engine's transaction takes its place.
 *
 * Any other top-level `BEGIN`, `COMMIT`, `CANCEL` or `USE` is refused.
 * SurrealDB runs what follows a failed or finished transaction on its own, so
 * a nested `BEGIN` would undo the migration and still record it as applied.
 */
export const surrealMigration = (
  record: MigrationRecord,
): Effect.Effect<MigrationRecord, MigrationError> => {
  const scanned = scanSqlScript(record.sql, "surrealql");
  const unterminated = scanned.at(-1)?.unterminated;
  if (unterminated !== undefined) {
    return Effect.fail(
      new MigrationError({
        message: `Migration ${record.name} has a ${unterminated} that never ends.`,
      }),
    );
  }
  const wrapped = keywordOf(scanned[0]) === "BEGIN" && keywordOf(scanned.at(-1)) === "COMMIT";
  const statements = wrapped ? scanned.slice(1, -1) : scanned;
  const refused = statements.map(keywordOf).find((keyword) => keyword !== undefined);
  return refused === undefined
    ? Effect.succeed({ ...record, statements: statements.map(({ sql }) => sql) })
    : Effect.fail(
        new MigrationError({
          message:
            `Migration ${record.name} runs ${refused}, but a migration runs in one transaction ` +
            `with its history row, on one database. Remove the statement, or split the file.`,
        }),
      );
};
