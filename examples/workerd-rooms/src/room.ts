import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";

/**
 * A chat room: one instance per room name, with the room's messages in the
 * instance's own SQLite database. Whichever node a request reaches, it is
 * sent to the one node that runs the room.
 */
export default class Room extends Workerd.DurableObject<Room>()(
  "Room",
  Effect.gen(function* () {
    const state = yield* Workerd.DurableObjectState;

    return Effect.gen(function* () {
      yield* state.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT NOT NULL, text TEXT NOT NULL)",
      );

      return {
        post: (author: string, text: string) =>
          state.storage.sql
            .exec("INSERT INTO messages (author, text) VALUES (?, ?)", author, text)
            .pipe(Effect.asVoid),
        history: () =>
          state.storage.sql
            .exec<{
              author: string;
              text: string;
            }>("SELECT author, text FROM messages ORDER BY id")
            .pipe(Effect.flatMap((cursor) => cursor.toArray())),
      };
    });
  }),
) {}
