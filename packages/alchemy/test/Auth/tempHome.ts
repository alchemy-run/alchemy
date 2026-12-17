import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import { ProfileStore, ProfileStoreLive } from "@/Auth/Profile.ts";
import { resetVaults } from "@/Auth/Vault.ts";

export type TempHomeServices =
  | FileSystem.FileSystem
  | Path.Path
  | SecureRandom.SecureRandom
  | ProfileStore;

/**
 * Run `effect` with `ALCHEMY_HOME` at a fresh temp directory, passed in.
 * The home reaches the code under test through a `ConfigProvider`, beneath
 * the profile store too, never through `process.env`: Effect's default
 * provider snapshots the environment once, so a variable set later would be
 * ignored and the real `~/.alchemy` used instead.
 */
export const withTempHome = <A, E>(
  effect: (home: string) => Effect.Effect<A, E, TempHomeServices>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-home-" }));
    yield* Effect.acquireRelease(Effect.sync(resetVaults), () => Effect.sync(resetVaults));
    return yield* effect(home).pipe(
      Effect.provide(ProfileStoreLive),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ ALCHEMY_HOME: home }),
      ),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)),
  );
