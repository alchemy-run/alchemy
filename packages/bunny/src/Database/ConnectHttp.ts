import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Connect, type ConnectClient, type ConnectOptions } from "./Connect.ts";
import type { Database } from "./Database.ts";
import { DatabaseToken } from "./DatabaseToken.ts";

/**
 * Runtime layer for {@link Connect}, usable on any host: the database's URL
 * and a token minted for this host are bound into the host's env through its
 * `RuntimeContext`, the token as a secret.
 *
 * bunny.net has no federated path to a database (see `BunnyBindings`): its
 * data plane takes one credential, a database token.
 *
 * @layer
 * @provides Bunny.Database.Connect
 * @product Bunny Database
 */
export const ConnectHttp = Layer.effect(
  Connect,
  Effect.gen(function* () {
    const Token = yield* DatabaseToken;
    return Effect.fn(function* (database: Database, options?: ConnectOptions) {
      const host = yield* Binding.Host;
      const authorization = options?.authorization ?? "full-access";
      // One token per host, database and access level: a second `Connect` to
      // the same database resolves to the first token.
      const token = yield* Token(
        `${host?.LogicalId ?? ""}${database.LogicalId}${authorization === "read-only" ? "ReadOnly" : ""}Token`,
        { database: database.databaseId, authorization },
      );
      const url = yield* database.url;
      const authToken = yield* token.token;
      return { url, authToken } satisfies ConnectClient;
    });
  }),
);
