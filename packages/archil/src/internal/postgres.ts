/**
 * Archil Postgres app instances, shared by the `PostgresDatabase` resource
 * and the run-time Postgres bindings.
 */
import * as archil from "@distilled.cloud/archil";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { runtimeName, runtimePrefix } from "../ArchilBindings.ts";

/** The app id Archil's catalog lists Postgres under. */
export const POSTGRES_APP = "postgres";

/** Archil serves every database's TLS endpoint on port 443. */
export const POSTGRES_PORT = 443;

/** Longest database name Archil accepts. */
export const MAX_POSTGRES_NAME = 63;

/** Archil answered without a connection detail the database needs. */
export class PostgresDatabaseUnexpectedResponse extends Data.TaggedError(
  "Archil.PostgresDatabaseUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/** How to reach one Archil Postgres database. */
export interface PostgresConnection {
  /** App instance id (`app-…`). */
  instanceId: string;
  /** Database name. */
  name: string;
  /** TLS hostname to connect to. */
  host: string;
  /** Port to connect to. Always `443`. */
  port: number;
  /** Name of the Postgres database to connect to. */
  database: string;
  /** Postgres user. */
  username: string;
  /** Password of the Postgres user. */
  password: Redacted.Redacted<string>;
  /**
   * A `postgresql://` URL with the password, for any Postgres driver. It
   * sets `sslmode=verify-full`, so the driver checks the server's
   * certificate.
   */
  connectionString: Redacted.Redacted<string>;
  /** When the database was created (ISO 8601). */
  createdAt: string;
}

/** Map an app instance, read with its secrets, to its connection. */
export const toConnection = Effect.fn(function* (instance: archil.AppInstance) {
  const host = reveal(instance.outputs.host);
  const database = reveal(instance.outputs.database);
  const username = reveal(instance.outputs.username);
  const password = reveal(instance.outputs.password);
  if (!host || !database || !username || password === undefined) {
    return yield* new PostgresDatabaseUnexpectedResponse({
      message: `Archil returned Postgres database ${instance.id} without its host, database, username or password`,
    });
  }
  return {
    instanceId: instance.id,
    name: instance.name ?? instance.id,
    host,
    port: POSTGRES_PORT,
    database,
    username,
    password: Redacted.make(password),
    connectionString: Redacted.make(
      `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${POSTGRES_PORT}/${encodeURIComponent(database)}?sslmode=verify-full`,
    ),
    createdAt: instance.created_at,
  } satisfies PostgresConnection;
});

/** Every Postgres database in the region, without secrets. */
export const listPostgresDatabases = () =>
  archil
    .listAppInstancesOfApp({ app: POSTGRES_APP })
    .pipe(Effect.map(({ data }) => data.instances));

/** Get a database with its secrets, or `undefined` when it is gone. */
export const getPostgresDatabase = (instanceId: string) =>
  archil.getAppInstance({ instance_id: instanceId, include_secrets: true }).pipe(
    Effect.map(({ data }) => data),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** Find a database by name, with its secrets. */
export const findPostgresDatabaseByName = Effect.fn(function* (name: string) {
  const instances = yield* listPostgresDatabases();
  const found = instances.find((instance) => instance.name === name);
  return found ? yield* getPostgresDatabase(found.id) : undefined;
});

/**
 * Create a database, or read the one that already has this name. The
 * create answers with the secrets; a concurrent create of the same name
 * conflicts, so read the winner.
 */
export const ensurePostgresDatabase = Effect.fn(function* (name: string) {
  const existing = yield* findPostgresDatabaseByName(name);
  if (existing) return existing;
  const created = yield* archil.createAppInstance({ app: POSTGRES_APP, name }).pipe(
    Effect.map(({ data }) => data),
    Effect.catchTag("Conflict", () => findPostgresDatabaseByName(name)),
  );
  if (!created) {
    return yield* new PostgresDatabaseUnexpectedResponse({
      message: `Archil reported a conflict creating Postgres database ${name}, but no database has that name`,
    });
  }
  return created;
});

/** Delete a database. Deleting a missing one succeeds. */
export const deletePostgresDatabase = (instanceId: string) =>
  archil
    .deleteAppInstance({ instance_id: instanceId })
    .pipe(Effect.catchTag("NotFound", () => Effect.void));

/**
 * The owner prefix every run-time Postgres binding on a host stamps on the
 * databases it reaches, and a name's full form under it. All four bindings
 * share the `Postgres` label, so they address the same databases.
 */
export const runtimePostgresNames = Effect.fn(function* () {
  const { prefix } = yield* runtimePrefix("Postgres");
  return {
    prefix,
    fullName: (name: string) => runtimeName(prefix, name, MAX_POSTGRES_NAME),
  };
});
