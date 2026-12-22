import * as Surrealdb from "@alchemy.run/surrealdb";
import * as Effect from "effect/Effect";

/** An Earth cluster for this stage. */
export const Cluster = Surrealdb.Cluster("Cluster");

export const Notes = Effect.gen(function* () {
  return yield* Surrealdb.Database("Notes", {
    cluster: yield* Cluster,
    namespace: "app",
    migrations: "./migrations",
  });
});

/** What the Worker signs in as. Alchemy generates the password. */
export const NotesUser = Effect.gen(function* () {
  return yield* Surrealdb.User("NotesUser", {
    database: yield* Notes,
    roles: ["EDITOR"],
  });
});
