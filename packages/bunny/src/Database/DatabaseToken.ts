import * as database from "@distilled.cloud/bunny/database";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import type { Providers } from "../Providers.ts";

/** `expiration` is not a duration such as `"30 days"`. */
export class DatabaseTokenInvalidExpiration extends Data.TaggedError(
  "DatabaseTokenInvalidExpiration",
)<{
  readonly message: string;
}> {}

/** Access level of a Bunny Database token. */
export type TokenAuthorization = "full-access" | "read-only";

export interface DatabaseTokenProps {
  /**
   * Id of the database the token grants access to (`db.databaseId`). A
   * different database mints a new token.
   */
  database: string;
  /**
   * Access level granted by the token: `read-only` can only read,
   * `full-access` can also write and change the schema. Changing it mints a
   * new token.
   * @default "full-access"
   */
  authorization?: TokenAuthorization;
  /**
   * Token lifetime as a duration, e.g. `"30 days"`, `"12 hours"`. Omit for a
   * token that never expires. A token within an hour of its expiry is minted
   * again on the next deploy. Changing it mints a new token.
   * @default never expires
   */
  expiration?: string;
}

export interface DatabaseTokenAttributes {
  /** The token (a JWT), sent as `Authorization: Bearer <token>`. */
  token: Redacted.Redacted<string>;
  /** Id of the database the token was minted for. */
  database: string;
  /** Access level granted by the token. */
  authorization: TokenAuthorization;
  /** Expiry as epoch milliseconds, or `undefined` for a token that never expires. */
  expiresAt: number | undefined;
}

export type DatabaseToken = Resource<
  "Bunny.Database.DatabaseToken",
  DatabaseTokenProps,
  DatabaseTokenAttributes,
  never,
  Providers
>;

/**
 * A token that lets a program run SQL on one Bunny Database. A Worker,
 * Function or Edge Script should use {@link Connect}, which creates one for
 * its host. Use `DatabaseToken` for anything else, such as a container or a
 * CI job.
 *
 * The token is minted once and kept (encrypted) in state, so a redeploy hands
 * out the same token. Changing a prop mints a new one.
 *
 * bunny.net can't list tokens or cancel a single one. The token a changed
 * prop replaces keeps working until it expires, and so does the token of a
 * destroyed `DatabaseToken`. Deleting the database ends all of its tokens.
 * To end a leaked token on a database you keep, give tokens an `expiration`,
 * or revoke every token of the database at once (**Access** in the dashboard,
 * or `POST /v3/databases/{id}/auth/revoke`) and deploy with changed token
 * props to mint new ones.
 *
 * :::caution
 * Destroying a `DatabaseToken`, or changing one of its props, does not
 * revoke the token: it keeps running SQL on the database until its
 * `expiration`, or for as long as the database exists when it has none.
 * Treat a token that leaked as live until you revoke every token of the
 * database.
 * :::
 * @see https://docs.bunny.net/database/connect/sql-api
 *
 * ### Creating a token
 * **Example:** Full-access token
 * ```typescript
 * const db = yield* Bunny.Database.Database("Db", {});
 * const token = yield* Bunny.Database.DatabaseToken("Token", {
 *   database: db.databaseId,
 * });
 * ```
 *
 * **Example:** Read-only token that expires after thirty days
 * ```typescript
 * const db = yield* Bunny.Database.Database("Db", {});
 * const token = yield* Bunny.Database.DatabaseToken("ReadOnly", {
 *   database: db.databaseId,
 *   authorization: "read-only",
 *   expiration: "30 days",
 * });
 * ```
 *
 * @resource
 * @product Bunny Database
 */
export const DatabaseToken = Resource<DatabaseToken>("Bunny.Database.DatabaseToken");

/** Mint again a token that expires within the hour. */
const RENEW_WITHIN_MS = 60 * 60 * 1000;

const expiring = Effect.fn(function* (output: DatabaseTokenAttributes) {
  if (output.expiresAt === undefined) return false;
  const now = yield* Clock.currentTimeMillis;
  return output.expiresAt - now <= RENEW_WITHIN_MS;
});

export const DatabaseTokenProvider = () =>
  Provider.effect(
    DatabaseToken,
    Effect.gen(function* () {
      const generate = yield* database.generateDatabaseTokenV3;

      return {
        // An unchanged token that is about to expire still needs an update,
        // so the deploy mints it again.
        diff: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          return (yield* expiring(output)) ? ({ action: "update" } as const) : undefined;
        }),

        // bunny.net can't list tokens, so there is nothing to observe: the
        // token in state is kept while the props it was minted for still
        // hold, and minted otherwise.
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          const authorization = news.authorization ?? "full-access";
          if (
            output !== undefined &&
            olds !== undefined &&
            output.database === news.database &&
            output.authorization === authorization &&
            olds.expiration === news.expiration &&
            !(yield* expiring(output))
          ) {
            return output;
          }

          const lifetime =
            news.expiration === undefined
              ? undefined
              : // `Duration.Input` only admits strings it can prove well-formed; an
                // ill-formed one is `None`, refused just below.
                Duration.fromInput(news.expiration as Duration.Input);
          if (lifetime !== undefined && Option.isNone(lifetime)) {
            return yield* new DatabaseTokenInvalidExpiration({
              message: `expiration "${news.expiration}" is not a duration such as "30 days"`,
            });
          }
          const now = yield* DateTime.now;
          const expires =
            lifetime === undefined ? undefined : DateTime.addDuration(now, lifetime.value);
          const { Token } = yield* generate({
            db_id: news.database,
            Authorization: authorization,
            ExpiresAt: expires === undefined ? undefined : DateTime.formatIso(expires),
          });
          return {
            token: Token,
            database: news.database,
            authorization,
            expiresAt: expires === undefined ? undefined : DateTime.toEpochMillis(expires),
          };
        }),

        // bunny.net can only revoke every token of a database at once, which
        // would break tokens this resource doesn't own: the token simply
        // stops being tracked.
        delete: () => Effect.void,
      };
    }),
  );
