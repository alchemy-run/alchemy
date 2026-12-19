import { expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import path from "pathe";
import { AuthError } from "@/Auth/AuthProvider.ts";
import { CredentialsStore, CredentialsStoreLive } from "@/Auth/Credentials.ts";
import { profileCredentialsDirPath, rootDir } from "@/Auth/Paths.ts";

const TestCredentials = Schema.Struct({ type: Schema.Literal("apiKey"), apiKey: Schema.String });

/**
 * Run `effect` with `ALCHEMY_HOME` at a scoped temp directory, provided
 * through `Config` (never `process.env`, which `Config` reads only once).
 */
const withTempHome = <A, E>(
  effect: Effect.Effect<A, E, CredentialsStore | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-credentials-" });
    return yield* effect.pipe(
      Effect.provide(CredentialsStoreLive),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ ALCHEMY_HOME: dir }),
      ),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.provide(SecureRandom.layerWebCrypto),
  );

it.live(
  "fails read with a reconfigure hint when the stored shape is wrong",
  () =>
    withTempHome(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const store = yield* CredentialsStore;
        const dir = profileCredentialsDirPath(yield* rootDir, "test");
        yield* fs.makeDirectory(dir, { recursive: true });
        // valid JSON, but not the declared credential shape
        yield* fs.writeFileString(
          path.join(dir, "provider.json"),
          JSON.stringify({ token: "not-the-shape" }),
        );
        const error = yield* store.read("test", "provider", TestCredentials).pipe(Effect.flip);

        expect(error).toBeInstanceOf(AuthError);
        expect(error.message).toContain("do not match the expected shape");
        expect(error.message).toContain("--reconfigure");
      }),
    ),
  { tags: ["unit", "local"], exclusive: true },
);

it.live(
  "round-trips credentials sealed on disk",
  () =>
    withTempHome(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const store = yield* CredentialsStore;
        yield* store.write("test", "provider", TestCredentials, { type: "apiKey", apiKey: "k" });
        expect(yield* store.read("test", "provider", TestCredentials)).toEqual({
          type: "apiKey",
          apiKey: "k",
        });
        const raw = yield* fs.readFileString(
          path.join(profileCredentialsDirPath(yield* rootDir, "test"), "provider.sealed"),
        );
        expect(raw).not.toContain('"apiKey"');
        expect(JSON.parse(raw).format).toBe("alchemy.sealed/v1");
      }),
    ),
  { tags: ["unit", "local"], exclusive: true },
);

it.live(
  "surfaces credential deletion failures",
  () =>
    withTempHome(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const store = yield* CredentialsStore;
        yield* store.write("test", "provider", TestCredentials, { type: "apiKey", apiKey: "k" });
        const dir = profileCredentialsDirPath(yield* rootDir, "test");
        yield* fs.chmod(dir, 0o500);
        const deleteError = yield* store.delete("test", "provider").pipe(Effect.flip);
        const profileError = yield* store.deleteProfile("test").pipe(Effect.flip);
        yield* fs.chmod(dir, 0o700);

        expect(deleteError).toBeInstanceOf(AuthError);
        expect(deleteError.message).toContain("Could not delete credentials at");
        expect(profileError).toBeInstanceOf(AuthError);
        expect(profileError.message).toContain("Could not delete credentials for profile 'test'");
      }),
    ),
  { tags: ["unit", "local"], exclusive: true },
);

it.live(
  "ignores missing credential files",
  () =>
    withTempHome(
      Effect.gen(function* () {
        const store = yield* CredentialsStore;
        yield* store.delete("test", "provider");
        yield* store.deleteProfile("test");
        expect(yield* store.read("test", "provider", TestCredentials)).toBeUndefined();
      }),
    ),
  { tags: ["unit", "local"], exclusive: true },
);
