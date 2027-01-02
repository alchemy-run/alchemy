import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import { Rpc, RpcGroup } from "effect/rpc";
import * as Schema from "effect/Schema";
import * as Global from "../Global/Rpc.ts";
import { getVault, type Vault, VaultError, type VaultRead } from "./Vault.ts";

const DocumentEntry = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["file", "directory"]),
});

const VaultReadSchema = Schema.Union([
  Schema.TaggedStruct("Found", { text: Schema.String }),
  Schema.TaggedStruct("Missing", {}),
  Schema.TaggedStruct("Unreadable", { reason: Schema.String }),
]);

/**
 * The coordinator's profile store, for project copies of alchemy: it seals
 * and opens documents with each profile's key, and the copy that uses them
 * decodes them. The key never leaves the coordinator.
 */
export const Profiles = Global.service(
  "alchemy/Profiles",
  1,
  RpcGroup.make(
    Rpc.make("list", {
      payload: { dir: Schema.String },
      success: Schema.Array(DocumentEntry),
      error: Global.GlobalError,
    }),
    Rpc.make("read", {
      payload: { key: Schema.String },
      success: VaultReadSchema,
      error: Global.GlobalError,
    }),
    Rpc.make("write", {
      payload: { key: Schema.String, text: Schema.String },
      error: Global.GlobalError,
    }),
    Rpc.make("remove", {
      payload: { key: Schema.String, recursive: Schema.optional(Schema.Boolean) },
      success: Schema.Boolean,
      error: Global.GlobalError,
    }),
    Rpc.make("rename", {
      payload: { from: Schema.String, to: Schema.String },
      error: Global.GlobalError,
    }),
    Rpc.make("makeDirectory", { payload: { dir: Schema.String }, error: Global.GlobalError }),
  ),
);

const toVault = <A>(effect: Effect.Effect<A, Global.GlobalError>) =>
  Effect.mapError(effect, (error) => new VaultError({ message: error.message, cause: error }));

/** A vault that forwards every call to the coordinator for `home`. */
export const remoteVault = (home: string): Vault => {
  const profiles = Global.client(Profiles, home);
  return {
    list: (dir) => toVault(profiles.list({ dir })),
    read: (key) => toVault(profiles.read({ key })) as Effect.Effect<VaultRead, VaultError>,
    write: (key, text) => toVault(profiles.write({ key, text })),
    remove: (key, options) => toVault(profiles.remove({ key, recursive: options?.recursive })),
    rename: (from, to) => toVault(profiles.rename({ from, to })),
    makeDirectory: (dir) => toVault(profiles.makeDirectory({ dir })),
  };
};

const toGlobal = <A>(effect: Effect.Effect<A, VaultError>) =>
  Effect.mapError(effect, (error) => Global.GlobalError.make({ message: error.message }));

/** Serve the coordinator's vault until stdin closes. */
export const serve: Effect.Effect<
  void,
  never,
  FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
> = Effect.gen(function* () {
  const vault = yield* getVault;
  yield* Global.serve([
    Global.implement(Profiles, {
      list: ({ dir }) => toGlobal(vault.list(dir)),
      read: ({ key }) => toGlobal(vault.read(key)),
      write: ({ key, text }) => toGlobal(vault.write(key, text)),
      remove: ({ key, recursive }) => toGlobal(vault.remove(key, { recursive })),
      rename: ({ from, to }) => toGlobal(vault.rename(from, to)),
      makeDirectory: ({ dir }) => toGlobal(vault.makeDirectory(dir)),
    }),
  ]);
});
