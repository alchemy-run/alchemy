/**
 * The driver types the migration executors and the driver loaders take and
 * hand out. `mysql2`, `pg` and `tedious` are optional peers, so a project may
 * have none of them, and the declarations of every provider that reaches one
 * of these modules would fail to type-check there.
 *
 * Each alias is the driver's own type where its declarations are installed, and
 * its `@ts-ignore` keeps the emitted declaration valid where they aren't. It
 * has to be a doc comment on a one-line alias: declaration emit drops line
 * comments.
 */

/** @ts-ignore */
export type MySqlConnection = import("mysql2/promise").Connection;
/** @ts-ignore */
export type MySqlConnectionOptions = import("mysql2/promise").ConnectionOptions;
/** @ts-ignore */
export type MySqlModule = typeof import("mysql2/promise");
/** @ts-ignore */
export type MySqlPool = import("mysql2/promise").Pool;
/** @ts-ignore */
export type MySqlPoolOptions = import("mysql2/promise").PoolOptions;
/** @ts-ignore */
export type PgClient = import("pg").Client;
/** @ts-ignore */
export type PgClientConfig = import("pg").ClientConfig;
/** @ts-ignore */
export type PgModule = typeof import("pg");
/** @ts-ignore */
export type PgPool = import("pg").Pool;
/** @ts-ignore */
export type PgPoolConfig = import("pg").PoolConfig;
/** @ts-ignore */
export type TsqlConnection = import("tedious").Connection;
/** @ts-ignore */
export type TsqlConnectionConfiguration = import("tedious").ConnectionConfiguration;
/** @ts-ignore */
export type TsqlModule = typeof import("tedious");
/** @ts-ignore */
export type TsqlRequest = import("tedious").Request;
