import * as Context from "effect/Context";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import path from "pathe";
import { profileCommandHint } from "../Util/interactive.ts";
import { AuthError } from "./AuthProvider.ts";
import { profileCredentialsDirPath, rootDir } from "./Paths.ts";
import { validateProfileName } from "./Profile.ts";
import { getVault, type VaultError } from "./Vault.ts";

export const credentialsFilePath = (root: string, profile: string, provider: string) =>
  path.join(profileCredentialsDirPath(root, profile), `${provider}.json`);

/**
 * Service exposing per-profile credential file helpers. All methods have
 * `R = never` — the {@link FileSystem.FileSystem} requirement is captured
 * by {@link CredentialsStoreLive} when the layer is built.
 *
 * Reads and writes go through the provider's declared credential schema, so
 * a hand-edited or corrupted secrets file surfaces as a typed `AuthError`
 * (with a reconfigure hint) instead of propagating malformed data into API
 * calls.
 */
export interface CredentialsStoreService {
  readonly read: <A, E>(
    profile: string,
    provider: string,
    schema: Schema.Codec<A, E>,
  ) => Effect.Effect<A | undefined, AuthError>;
  readonly write: <A, E>(
    profile: string,
    provider: string,
    schema: Schema.Codec<A, E>,
    credentials: A,
  ) => Effect.Effect<void, AuthError>;
  readonly delete: (profile: string, provider: string) => Effect.Effect<void, AuthError>;
  /**
   * Recursively remove the `~/.alchemy/credentials/{profile}` directory
   * containing all per-provider secrets for `profile`. No-op if it doesn't exist.
   */
  readonly deleteProfile: (profile: string) => Effect.Effect<void, AuthError>;
  /**
   * The same store rooted at `dirFor(root, profile)` instead of
   * `~/.alchemy/credentials/{profile}` — for caches kept beside a profile
   * rather than with its credentials. `root` is alchemy's home directory.
   */
  readonly scoped: (dirFor: (root: string, profile: string) => string) => CredentialsStoreService;
}

export class CredentialsStore extends Context.Service<CredentialsStore, CredentialsStoreService>()(
  "Alchemy::CredentialsStore",
) {}

export const CredentialsStoreLive = Layer.effect(
  CredentialsStore,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
    >();
    // Opened on first use: building the layer never starts the coordinator.
    const vault = getVault.pipe(Effect.provideContext(context));

    // `root` is read on every call, so a home set after the layer is built
    // (a test's temp `ALCHEMY_HOME`) is the one used.
    const make = (dirFor: (root: string, profile: string) => string): CredentialsStoreService => {
      const validateCredentialPath = validateCredentialPathIn(dirFor);
      const fromVault = (message: string) => (cause: VaultError) =>
        AuthError.make({ message: `${message}: ${cause.message}`, cause });

      const read = <A, E>(profile: string, provider: string, schema: Schema.Codec<A, E>) =>
        Effect.gen(function* () {
          const key = yield* validateCredentialPath(profile, provider);
          const filePath = path.join(yield* rootDir, key);
          const document = yield* vault.pipe(
            Effect.flatMap((v) => v.read(key)),
            Effect.mapError(fromVault(`Could not read credentials at '${filePath}'`)),
          );
          if (document._tag === "Missing") return undefined;
          if (document._tag === "Unreadable") {
            return yield* AuthError.make({
              message: `Stored credentials at '${filePath}' were left as they are: ${document.reason}.`,
            });
          }
          const json = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
            document.text,
          ).pipe(
            Effect.mapError((cause) =>
              AuthError.make({
                message: `Stored credentials at '${filePath}' contain invalid JSON.`,
                cause,
              }),
            ),
          );
          const command = yield* profileCommandHint(
            `alchemy profile edit --profile ${profile} --reconfigure ${provider}`,
          );
          return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
            Effect.mapError((cause) =>
              AuthError.make({
                message:
                  `Stored credentials at '${filePath}' do not match the expected shape. ` +
                  `Run \`${command}\` to replace them.`,
                cause,
              }),
            ),
          );
        });

      const write = <A, E>(
        profile: string,
        provider: string,
        schema: Schema.Codec<A, E>,
        credentials: A,
      ) =>
        Effect.gen(function* () {
          const key = yield* validateCredentialPath(profile, provider);
          const encoded = yield* Schema.encodeEffect(schema)(credentials).pipe(
            Effect.mapError((cause) =>
              AuthError.make({
                message: `Credentials for '${provider}' do not match the declared schema.`,
                cause,
              }),
            ),
          );
          const root = yield* rootDir;
          yield* vault.pipe(
            Effect.flatMap((v) => v.write(key, JSON.stringify(encoded, null, 2))),
            Effect.mapError(fromVault(`Could not write credentials at '${path.join(root, key)}'`)),
          );
        });

      const remove_ = (profile: string, provider: string): Effect.Effect<void, AuthError> =>
        validateCredentialPath(profile, provider).pipe(
          Effect.flatMap((key) =>
            Effect.flatMap(rootDir, (root) =>
              vault.pipe(
                Effect.flatMap((v) => v.remove(key)),
                Effect.mapError(
                  fromVault(`Could not delete credentials at '${path.join(root, key)}'`),
                ),
              ),
            ),
          ),
          Effect.asVoid,
        );

      const deleteProfile = (profile: string) =>
        Effect.gen(function* () {
          yield* validateProfileName(profile).pipe(
            Effect.mapError((cause) => AuthError.make({ message: cause.message, cause })),
          );
          const dir = yield* vaultKey(dirFor(yield* rootDir, profile));
          yield* vault.pipe(
            Effect.flatMap((v) => v.remove(dir, { recursive: true })),
            Effect.mapError(fromVault(`Could not delete credentials for profile '${profile}'`)),
          );
        });

      return {
        read,
        write,
        delete: remove_,
        deleteProfile,
        scoped: make,
      } satisfies CredentialsStoreService;
    };

    return make(profileCredentialsDirPath);
  }),
);

/** A directory under `~/.alchemy` as a vault key. */
const vaultKey = (dir: string): Effect.Effect<string, AuthError> =>
  Effect.flatMap(rootDir, (root) => {
    const relative = path.relative(root, dir);
    return relative === "" || relative.startsWith("..") || path.isAbsolute(relative)
      ? Effect.fail(AuthError.make({ message: `'${dir}' is not inside '${root}'.` }))
      : Effect.succeed(relative);
  });

const CREDENTIAL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const validateCredentialPathIn =
  (dirFor: (root: string, profile: string) => string) => (profile: string, provider: string) =>
    Effect.gen(function* () {
      yield* validateProfileName(profile).pipe(
        Effect.mapError((cause) => AuthError.make({ message: cause.message, cause })),
      );
      if (!CREDENTIAL_KEY_PATTERN.test(provider)) {
        return yield* AuthError.make({
          message: `Invalid credential key '${provider}'.`,
        });
      }
      return `${yield* vaultKey(dirFor(yield* rootDir, profile))}/${provider}.json`;
    });

export function displayRedacted(r: Redacted.Redacted<string>, visibleChars = 4): string {
  const raw = Redacted.value(r);
  if (raw.length <= visibleChars) return "****";
  return `${raw.slice(0, visibleChars)}****`;
}
