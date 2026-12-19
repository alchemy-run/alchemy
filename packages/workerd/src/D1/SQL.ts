/**
 * Effect SQL over a D1 binding: `yield* Workerd.D1.SQL(db)` is a
 * `SqlClient` whose statements run on the database `db` is bound to.
 */
export { D1 as SQL, D1Layer as SQLLayer, type D1Config as SQLConfig } from "@alchemy.run/sql/D1";
