import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { ClusterRef } from "./Cluster.ts";
import { sameDatabase, type DatabaseRef } from "./Database.ts";
import {
  canSignIn,
  databaseExists,
  define,
  defineSecret,
  identifier,
  openSession,
  physicalName,
  query,
  passwordLiteral,
  type Session,
} from "./internal/Sql.ts";
import type { Providers } from "./Providers.ts";

/** The database a user belongs to does not exist. */
export class DatabaseNotFound extends Data.TaggedError("Surrealdb.DatabaseNotFound")<{
  readonly message: string;
}> {}

/** Built-in SurrealDB role. */
export type UserRole = "OWNER" | "EDITOR" | "VIEWER";

export interface UserProps {
  /**
   * The database the user signs in to: a `Database`, or the `cluster`,
   * `namespace` and `name` of one. Changing it replaces the user.
   */
  database: DatabaseRef;
  /**
   * User name, unique within the database. If omitted, a unique name is
   * generated. Changing it replaces the user.
   */
  name?: string;
  /**
   * What the user may do on its database. `VIEWER` reads records, `EDITOR`
   * also writes them and changes tables, and `OWNER` also manages users.
   * SurrealDB answers a `VIEWER`'s write with success and an empty result,
   * not with an error. Changing it keeps the password.
   */
  roles: [UserRole, ...UserRole[]];
  /**
   * Password. If omitted, one is generated and kept in Alchemy's state.
   * Changing it sets the new password in place; removing it keeps the current
   * one.
   */
  password?: Redacted.Redacted<string>;
}

export interface UserAttributes {
  /** Cluster that holds the user's database. */
  cluster: ClusterRef;
  /** WebSocket URL for SurrealDB clients (`wss://<hostname>/rpc`). */
  endpoint: string;
  /** HTTPS URL for SurrealDB clients (`https://<hostname>/rpc`), for hosts that keep no connection open. */
  httpEndpoint: string;
  /** Namespace of the user's database. */
  namespace: string;
  /** Name of the database the user signs in to. */
  database: string;
  /** User name. */
  name: string;
  /** Password. */
  password: Redacted.Redacted<string>;
  /** Roles of the user on its database. */
  roles: string[];
}

export interface User extends Resource<
  "Surrealdb.User",
  UserProps,
  UserAttributes,
  never,
  Providers
> {}

/**
 * A user of one {@link Database}: what an application signs in with.
 *
 * SurrealDB never shows a password again, so Alchemy keeps it in its state,
 * redacted. When a user is updated, Alchemy signs in with that password and
 * sets it again if it no longer works. Like {@link Database}, a user can be
 * deployed with a personal access token.
 *
 * :::caution
 * Changing `database` or `name` replaces the user, and applications that
 * still use the old one are signed out.
 * :::
 *
 * ### Creating a User
 * **Example:** A user that reads and writes records
 * ```typescript
 * const user = yield* Surrealdb.User("App", { database: db, roles: ["EDITOR"] });
 * // user.endpoint, user.namespace, user.database, user.name and user.password
 * ```
 *
 * **Example:** A user that only reads
 * ```typescript
 * const reader = yield* Surrealdb.User("Reader", { database: db, roles: ["VIEWER"] });
 * ```
 *
 * **Example:** A user on a database this stack doesn't manage
 * ```typescript
 * const user = yield* Surrealdb.User("App", {
 *   database: {
 *     cluster: Surrealdb.Cluster.lookup({ name: "shared" }),
 *     namespace: "app",
 *     name: "main",
 *   },
 *   roles: ["EDITOR"],
 * });
 * ```
 *
 * ### Setting the password
 * **Example:** Use a password of your own
 * ```typescript
 * const user = yield* Surrealdb.User("App", {
 *   database: db,
 *   roles: ["EDITOR"],
 *   password: yield* Config.Redacted("DB_PASSWORD"),
 * });
 * ```
 *
 * ### Signing in
 * An Earth cluster signs a user in over its WebSocket or `POST /rpc`, which
 * is what the SurrealDB SDKs use. Its `/signin` endpoint and Basic
 * authentication refuse every user.
 *
 * **Example:** Sign in from a Cloudflare Worker
 * ```typescript
 * // init: each line binds one value to the Worker; the password is a secret
 * const user = yield* AppUser;
 * const endpoint = yield* user.httpEndpoint;
 * const namespace = yield* user.namespace;
 * const database = yield* user.database;
 * const username = yield* user.name;
 * const password = yield* user.password;
 *
 * // runtime
 * const scope = { namespace: yield* namespace, database: yield* database };
 * const login = { username: yield* username, password: Redacted.value(yield* password) };
 * const url = yield* endpoint;
 * const client = new Surreal();
 * yield* Effect.tryPromise(() =>
 *   client.connect(url, { ...scope, authentication: { ...scope, ...login } }),
 * );
 * ```
 *
 * ### Adopting a User
 * A user that already has the `name` you chose is refused unless you adopt
 * it. Its password can't be read, so adopting sets a new one: the one you
 * pass, or a generated one.
 *
 * **Example:** Take over a user
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * const user = yield* Surrealdb.User("App", {
 *   database: db,
 *   name: "app",
 *   roles: ["EDITOR"],
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product User
 */
export const User = Resource<User>("Surrealdb.User");

/** Stands for a password SurrealDB holds and Alchemy does not know. */
const UNKNOWN_PASSWORD = Redacted.make("");

const isKnown = (password: Redacted.Redacted<string>) => Redacted.value(password) !== "";

const generatePassword = Effect.sync(() =>
  Redacted.make(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")),
);

const DatabaseInfo = Schema.Struct({
  users: Schema.Array(Schema.Struct({ name: Schema.String, roles: Schema.Array(Schema.String) })),
});

/** The user as SurrealDB describes it, from a session on a database that exists. */
const findUser = Effect.fn(function* (session: Session, name: string) {
  const [info] = yield* query(session, "INFO FOR DB STRUCTURE;");
  const { users } = yield* Schema.decodeUnknownEffect(DatabaseInfo)(info);
  return users.find((user) => user.name === name);
});

/** Open a user's database, or `undefined` when it does not exist: selecting it would create it. */
const openDatabase = Effect.fn(function* ({ cluster, namespace, name }: DatabaseRef) {
  const session = yield* openSession(cluster);
  if (!(yield* databaseExists(session, namespace, name))) return undefined;
  return { ...session, namespace, database: name };
});

const databaseOf = ({ cluster, namespace, database }: UserAttributes): DatabaseRef => ({
  cluster,
  namespace,
  name: database,
});

const sameRoles = (a: readonly string[], b: readonly string[]) =>
  a.every((role) => b.includes(role)) && b.every((role) => a.includes(role));

const toAttributes = (
  { cluster: { organization, clusterId, hostname }, namespace, name: database }: DatabaseRef,
  user: { name: string; password: Redacted.Redacted<string>; roles: readonly string[] },
): UserAttributes => ({
  cluster: { organization, clusterId, hostname },
  endpoint: `wss://${hostname}/rpc`,
  httpEndpoint: `https://${hostname}/rpc`,
  namespace,
  database,
  name: user.name,
  password: user.password,
  roles: [...user.roles],
});

export const UserProvider = () =>
  Provider.succeed(User, {
    stables: ["cluster", "endpoint", "httpEndpoint", "namespace", "database", "name"],

    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      if (
        !sameDatabase(news.database, databaseOf(output)) ||
        (news.name !== undefined && news.name !== output.name)
      ) {
        return { action: "replace" } as const;
      }
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const target = output ? databaseOf(output) : olds?.database;
      if (target?.cluster === undefined) return undefined;
      const name = output?.name ?? (yield* physicalName(id, olds?.name));
      const user = yield* openDatabase(target).pipe(
        Effect.flatMap((session) => (session ? findUser(session, name) : Effect.undefined)),
        // `NotFound` here is the cluster itself: its users went with it.
        Effect.catchTag("NotFound", () => Effect.undefined),
      );
      if (user === undefined) return undefined;
      const attributes = toAttributes(target, {
        ...user,
        // `reconcile` sets a new password when this one does not sign in.
        password: output?.password ?? olds?.password ?? UNKNOWN_PASSWORD,
      });
      // Only an explicit name can be another owner's.
      return output !== undefined || olds?.name === undefined ? attributes : Unowned(attributes);
    }),

    reconcile: Effect.fn(function* ({ id, news, output, session: progress }) {
      const { database, roles } = news;
      const name = news.name ?? output?.name ?? (yield* physicalName(id, undefined));
      const kept = output && isKnown(output.password) ? output.password : undefined;
      const password = news.password ?? kept ?? (yield* generatePassword);
      const target = `${identifier(name)} ON DATABASE`;

      // Observe
      const session = yield* openDatabase(database);
      if (session === undefined) {
        return yield* new DatabaseNotFound({
          message: `SurrealDB database ${database.namespace}/${database.name} does not exist`,
        });
      }
      let user = yield* findUser(session, name);

      // Ensure
      if (user === undefined) {
        yield* progress.note(`Defining user ${name}...`);
        yield* defineSecret(
          session,
          `DEFINE USER IF NOT EXISTS ${target} PASSWORD ${passwordLiteral(password)} ROLES ${roles.join(", ")};`,
        );
        user = yield* findUser(session, name);
      }

      // Sync the roles. `ALTER USER` changes what it names and keeps the rest;
      // redefining a user without its password would clear the password.
      if (user === undefined || !sameRoles(user.roles, roles)) {
        yield* define(session, `ALTER USER ${target} ROLES ${roles.join(", ")};`);
      }

      // Sync the password. It can't be read, so signing in is how it is observed.
      if (!(yield* canSignIn(session, name, password))) {
        yield* defineSecret(session, `ALTER USER ${target} PASSWORD ${passwordLiteral(password)};`);
      }

      return toAttributes(database, { name, password, roles });
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* openDatabase(databaseOf(output)).pipe(
        Effect.flatMap((session) =>
          session
            ? define(session, `REMOVE USER IF EXISTS ${identifier(output.name)} ON DATABASE;`)
            : Effect.void,
        ),
        // The cluster itself is gone, and its users with it.
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),

    // No `list`, as for `Database`: nuke removes users with their cluster.
  });
