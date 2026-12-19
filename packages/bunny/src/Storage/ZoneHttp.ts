import * as storage from "@distilled.cloud/bunny/storage";
import * as Binding from "alchemy/Binding";
import { CurrentRuntimeContext, sanitizeKey } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { StorageZone } from "./StorageZone.ts";

/**
 * Shared scaffolding for the HTTP-backed Edge Storage bindings.
 *
 * The storage API takes one credential, a zone's password, and a zone has
 * two: a read-only one and one that reads and writes. A binding binds the
 * one its access level needs, with the zone's name and region, into the
 * host's env through {@link BunnyBindings.Bind}, and reads them back on the
 * first call.
 *
 * NOT exported from `index.ts`.
 */

/** What a binding may do to the zone's files, which picks the password. */
export type ZoneAccess = "read" | "write";

/** The env vars a storage binding sets on its host, per zone and access level. */
export const zoneEnv = (logicalId: string, access: ZoneAccess) => {
  const prefix = sanitizeKey(`ALCHEMY_BUNNY_STORAGE_${logicalId}`);
  return {
    name: `${prefix}_NAME`,
    region: `${prefix}_REGION`,
    password: `${prefix}_${access === "read" ? "READ" : "WRITE"}_PASSWORD`,
  };
};

/** The distilled storage operations, resolved once per binding layer. */
const zoneOperations = Effect.all({
  listFiles: BunnyBindings.withStorageCredentials(storage.listFiles),
  downloadFile: BunnyBindings.withStorageCredentials(storage.downloadFile),
  uploadFile: BunnyBindings.withStorageCredentials(storage.uploadFile),
  deleteFile: BunnyBindings.withStorageCredentials(storage.deleteFile),
});

export type ZoneOperations = Effect.Success<typeof zoneOperations>;

/** A zone value that can't be read where the binding was acquired. */
const unbound = (zone: StorageZone, what: string) =>
  Effect.die(
    new Error(
      `Bunny.Storage: the ${what} of storage zone ${zone.LogicalId} is not bound here. ` +
        `Bind the zone on a host (a Worker, a Function, an Edge Script) or in an Action.`,
    ),
  );

export const makeHttpZoneBinding = <Client>(options: {
  access: ZoneAccess;
  /** Label the binding: ``(bind, zone) => bind`Bunny.Storage.ReadZone(${zone})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    zone: StorageZone,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: ZoneOperations, zone: BunnyBindings.StorageZoneAccess) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const runtime = yield* CurrentRuntimeContext;
    const operations = yield* zoneOperations;

    return Effect.fn(function* (zone: StorageZone) {
      const env = zoneEnv(zone.LogicalId, options.access);
      const password = options.access === "read" ? zone.readOnlyPassword : zone.password;
      // What the host's env holds, read on the first call.
      const bound = <T>(name: string, what: string) =>
        runtime === undefined
          ? unbound(zone, what)
          : Effect.flatMap(runtime.get<T>(name), (value) =>
              value === undefined ? unbound(zone, what) : Effect.succeed(value),
            );
      let access: BunnyBindings.StorageZoneAccess = {
        name: bound<string>(env.name, "name"),
        region: bound<string>(env.region, "region"),
        password: bound<Redacted.Redacted<string>>(env.password, "password"),
      };
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(
          bind,
          zone,
        )({ env: { [env.name]: zone.name, [env.region]: zone.region, [env.password]: password } });
        const host = yield* Binding.Host;
        if (host === undefined && runtime !== undefined) {
          // No host to bind (a deploy-time Action): the Action captures the
          // zone's attributes instead.
          const name = yield* zone.name;
          const region = yield* zone.region;
          const secret = yield* password;
          access = { name, region, password: secret };
        }
      }
      const name = yield* Effect.cached(access.name);
      const region = yield* Effect.cached(access.region);
      const secret = yield* Effect.cached(access.password);
      return options.makeClient(operations, { name, region, password: secret });
    });
  });
