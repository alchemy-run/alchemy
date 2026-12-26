import { fileURLToPath } from "node:url";
import * as Fly from "@alchemy.run/fly";
import { FlyAuth } from "@alchemy.run/fly/AuthProvider";
import { fromAuthProvider, spritesFromAuthProvider } from "@alchemy.run/fly/Credentials";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials, SpritesCredentials, spritesCredentials } from "@distilled.cloud/fly-io";
import * as sprites from "@distilled.cloud/fly-io/sprites";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import { exec } from "alchemy/Util/exec";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { flyApi } from "./limit.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const ALCHEMY_BIN = fileURLToPath(new URL("../../../alchemy/bin/alchemy.js", import.meta.url));
const PROFILE = "fly-auth";

interface StoredFly {
  readonly method: string;
  readonly apiKey: string;
  readonly org?: string;
  readonly spritesToken?: string;
  readonly spritesTokenMinted?: boolean;
}

/** Sprites accepts the token: list the org's Sprites with it. */
const listsSprites = (token: string) =>
  sprites
    .listSprites({})
    .pipe(
      Effect.provide(
        Layer.mergeAll(spritesCredentials({ token: Redacted.make(token) }), FetchHttpClient.layer),
      ),
      Effect.result,
    );

/**
 * `alchemy profile edit` sets a Fly profile up from one Fly token: it finds
 * the token's organization and mints the Sprites token Sprites need, which
 * removing the provider revokes. A profile saved without one mints it on
 * first Sprites use.
 */
describe("AuthProvider", { tags: ["provider:fly", "provider:fly:auth", "live"] }, () => {
  test(
    "profile edit --add fly mints a Sprites token, --remove revokes it, and first use mints one",
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const flyToken = Redacted.value((yield* yield* Credentials).apiKey);
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-fly-auth-" });
      const flyFile = path.join(home, "profiles", PROFILE, "fly.json");
      const readStored = fs
        .readFileString(flyFile)
        .pipe(Effect.map((text) => (JSON.parse(text) as { values: StoredFly }).values));

      const cli = (...args: string[]) =>
        exec(
          ChildProcess.make("bun", [ALCHEMY_BIN, ...args, "--no-input"], {
            env: { ALCHEMY_HOME: home, FLY_API_TOKEN: flyToken },
            extendEnv: true,
          }),
        ).pipe(
          Effect.tap((result) =>
            Effect.sync(() =>
              expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0),
            ),
          ),
        );

      yield* cli("profile", "create", PROFILE);
      // Lower case on purpose: the provider registers as `Fly`.
      yield* cli(
        "profile",
        "edit",
        "--profile",
        PROFILE,
        "--add",
        "fly",
        "--method",
        "stored",
        "--set",
        "apiKey=env:FLY_API_TOKEN",
      );
      const configured = yield* readStored;
      expect(configured.method).toBe("stored");
      expect(configured.apiKey).toBe(flyToken);
      expect(configured.org).toEqual(expect.any(String));
      expect(configured.spritesTokenMinted).toBe(true);
      expect(Result.isSuccess(yield* listsSprites(configured.spritesToken!))).toBe(true);

      // Removing the provider revokes the token Alchemy minted.
      yield* cli("profile", "edit", "--profile", PROFILE, "--remove", "fly");
      expect(Result.isFailure(yield* listsSprites(configured.spritesToken!))).toBe(true);

      // A profile saved without a Sprites token mints one on first use.
      yield* cli(
        "profile",
        "edit",
        "--profile",
        PROFILE,
        "--add",
        "Fly",
        "--method",
        "stored",
        "--set",
        "apiKey=env:FLY_API_TOKEN",
        "--set",
        "spritesToken=supplied",
      );
      const supplied = yield* readStored;
      expect(supplied.spritesTokenMinted).toBe(false);
      const { spritesToken: _token, spritesTokenMinted: _minted, ...withoutToken } = supplied;
      yield* fs.writeFileString(
        flyFile,
        JSON.stringify({
          ...(JSON.parse(yield* fs.readFileString(flyFile)) as object),
          values: withoutToken,
        }),
      );
      const tempHome = ConfigProvider.fromUnknown({ ALCHEMY_HOME: home, ALCHEMY_PROFILE: PROFILE });
      // Fresh: the runner already built the shared store over the real home.
      const tempProfiles = Layer.fresh(
        Layer.mergeAll(ProfileStoreLive, FlyAuth).pipe(
          Layer.provideMerge(
            Layer.mergeAll(AuthProvidersLive, ConfigProvider.layer(tempHome), NodeServices.layer),
          ),
        ),
      );
      const firstUse = yield* Effect.flatMap(SpritesCredentials, (resolve) => resolve).pipe(
        Effect.provide(
          Layer.fresh(spritesFromAuthProvider().pipe(Layer.provideMerge(tempProfiles))),
        ),
      );
      const remembered = yield* readStored;
      expect(remembered.spritesToken).toBe(Redacted.value(firstUse.token));
      expect(remembered.spritesTokenMinted).toBe(true);
      expect(Result.isSuccess(yield* listsSprites(remembered.spritesToken!))).toBe(true);

      yield* cli("profile", "edit", "--profile", PROFILE, "--remove", "Fly");
      expect(Result.isFailure(yield* listsSprites(remembered.spritesToken!))).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(PlatformServices, fromAuthProvider().pipe(Layer.provide(FlyAuth))),
      ),
    ),
    { timeout: 120_000 },
  );
});
