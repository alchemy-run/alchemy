import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import type { Cluster } from "./Cluster.ts";
import { Connect, ConnectionStringMissing, type ConnectClient } from "./Connect.ts";
import type { ConnectionPool } from "./ConnectionPool.ts";
import type { Database } from "./Database.ts";

const envKeys = (target: { readonly LogicalId: string }) => {
  const id = target.LogicalId.replaceAll(/[^a-zA-Z0-9]/g, "_").toUpperCase();
  return {
    public: `DO_DATABASE_${id}_URI`,
    private: `DO_DATABASE_${id}_PRIVATE_URI`,
    ca: `DO_DATABASE_${id}_CA`,
  };
};

/**
 * `Connect` for any host: the connection URIs travel as secrets through
 * the host's runtime context.
 *
 * @layer
 * @product Managed Databases
 * @provides DigitalOcean.Databases.Connect
 */
export const ConnectHttp = Layer.succeed(
  Connect,
  Effect.fn(function* (target: Cluster | ConnectionPool | Database) {
    const keys = envKeys(target);
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      const runtime = yield* CurrentRuntimeContext;
      if (runtime !== undefined) {
        yield* runtime.set(keys.public, target.uri);
        yield* runtime.set(keys.private, target.privateUri);
        yield* runtime.set(keys.ca, target.caCertificate);
      }
    }
    // Read in the construction phase, where the host's runtime context is
    // present; request handlers close over the values.
    const runtime = globalThis.__ALCHEMY_RUNTIME__ ? yield* CurrentRuntimeContext : undefined;
    const lookup = <T>(key: string) =>
      runtime === undefined ? Effect.succeed(undefined) : runtime.get<T>(key);
    const boundPublic = yield* lookup<Redacted.Redacted<string>>(keys.public);
    const boundPrivate = yield* lookup<Redacted.Redacted<string>>(keys.private);
    const boundCa = yield* lookup<string>(keys.ca);
    const missing = new ConnectionStringMissing({ resourceName: target.LogicalId });
    const read = <A>(value: A | undefined) =>
      value === undefined || value === "" ? Effect.fail(missing) : Effect.succeed(value);
    return {
      connectionString: read(boundPublic),
      privateConnectionString: read(boundPrivate),
      caCertificate: read(boundCa),
    } satisfies ConnectClient;
  }),
);
