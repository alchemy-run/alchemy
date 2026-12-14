import type { QueryResponse } from "@distilled.cloud/motherduck/mcp";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** A database, share, user or role name MotherDuck would refuse. */
export class InvalidName extends Data.TaggedError("InvalidName")<{
  readonly value: string;
  readonly message: string;
}> {}

/**
 * A database or share name as a quoted DuckDB identifier. MotherDuck takes
 * any name under 255 characters without a period; control characters are
 * refused here too.
 */
export const sqlIdentifier = (kind: string, value: string): Effect.Effect<string, InvalidName> =>
  /^[^.\p{Cc}]{1,254}$/u.test(value)
    ? Effect.succeed(`"${value.replaceAll('"', '""')}"`)
    : Effect.fail(
        new InvalidName({
          value,
          message: `${kind} name ${JSON.stringify(value)} is not valid: use 1 to 254 characters, without periods or control characters`,
        }),
      );

/**
 * A username or role name as a quoted identifier, the form `GRANT` and
 * `REVOKE` take. Unlike a database name it may hold a period.
 */
export const sqlPrincipal = (
  kind: "User" | "Role",
  value: string,
): Effect.Effect<string, InvalidName> =>
  /^[^\p{Cc}]{1,254}$/u.test(value)
    ? Effect.succeed(`"${value.replaceAll('"', '""')}"`)
    : Effect.fail(
        new InvalidName({
          value,
          message: `${kind} name ${JSON.stringify(value)} is not valid: use 1 to 254 characters, without control characters`,
        }),
      );

/** A query result's rows as objects keyed by column name. */
export const rowsOf = (result: QueryResponse): Array<Record<string, unknown>> =>
  (result.rows ?? []).map((row) =>
    Object.fromEntries((result.columns ?? []).map((column, index) => [column, row[index]])),
  );

/** A DuckDB string literal: the only escape inside single quotes is a doubled quote. */
export const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
