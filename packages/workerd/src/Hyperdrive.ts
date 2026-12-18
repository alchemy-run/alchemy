import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Worker, WorkerEnvironment } from "./Worker.ts";

export interface HyperdriveProps {
  /** The database the binding reaches. */
  origin: {
    /** The database's hostname, as the pool's instances resolve it. */
    host: string;
    /**
     * The database's port.
     * @default 5432
     */
    port?: number;
    /** The database's name. */
    database: string;
    /** The user to connect as. */
    user: string;
    /** The user's password. */
    password: Redacted.Redacted<string>;
    /**
     * The connection string's scheme.
     * @default "postgres"
     */
    scheme?: "postgres" | "postgresql" | "mysql";
  };
}

export interface HyperdriveClient {
  /** Effect resolving to the native binding. */
  raw: Effect.Effect<cf.Hyperdrive, never, RuntimeContext>;
  /** A connection string a database driver takes, valid inside the Worker. */
  connectionString: Effect.Effect<Redacted.Redacted<string>, never, RuntimeContext>;
}

/**
 * A connection to a database outside the pool, as a Hyperdrive binding:
 * the Worker gets a connection string for its driver, and the instance
 * opens the connection to the database on its behalf.
 *
 * On workerd it is a passthrough. It pools and caches nothing: each
 * connection the Worker opens is one to the database.
 *
 * The password is a secret of the pool, which its instances read from their
 * environment as they start. It is never written to the node image.
 *
 * ### Connecting to a database
 * **Example:** A Postgres database, from a driver
 * ```typescript
 * const database = yield* Workerd.Hyperdrive("DATABASE", {
 *   origin: {
 *     host: "db.internal",
 *     database: "app",
 *     user: "app",
 *     password: Config.Redacted("DATABASE_PASSWORD"),
 *   },
 * });
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     const url = yield* database.connectionString;
 *     // new Client({ connectionString: Redacted.value(url) })
 *     return HttpServerResponse.text("connected");
 *   }),
 * };
 * ```
 *
 * @binding
 */
export const Hyperdrive = Effect.fn("Workerd.Hyperdrive")(function* (
  name: string,
  props: HyperdriveProps,
) {
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const passwordBinding = `${name}_PASSWORD`;
    yield* (yield* Worker).bind`${name}`({
      // A secret: the nodes read it from their environment as they start.
      env: { [passwordBinding]: props.origin.password },
      bindings: [
        {
          type: "hyperdrive",
          name,
          host: props.origin.host,
          port: props.origin.port ?? 5432,
          database: props.origin.database,
          user: props.origin.user,
          scheme: props.origin.scheme ?? "postgres",
          passwordBinding,
        },
      ],
    });
  }
  const env = yield* WorkerEnvironment;
  // Lazy: the binding is not in `env` until the Worker runs.
  const raw = Effect.sync(() => (env as Record<string, cf.Hyperdrive>)[name]!) as Effect.Effect<
    cf.Hyperdrive,
    never,
    RuntimeContext
  >;
  return {
    raw,
    connectionString: Effect.map(raw, (binding) => Redacted.make(binding.connectionString)),
  } satisfies HyperdriveClient;
});
