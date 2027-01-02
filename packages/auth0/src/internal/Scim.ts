import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isAlchemyManaged } from "../Ownership.ts";

/**
 * IDs of the connections Alchemy created (they carry its metadata markers).
 * SCIM configurations and tokens are owned through their connection, so
 * their `list` keeps only these.
 */
export const ownedConnectionIds = auth0.getConnections.items({ per_page: 100 }).pipe(
  Stream.runCollect,
  Effect.map(
    (connections) =>
      new Set(
        (Array.from(connections) as auth0.ConnectionForList[])
          .filter(
            (connection) => connection.id !== undefined && isAlchemyManaged(connection.metadata),
          )
          .map((connection) => connection.id!),
      ),
  ),
);
