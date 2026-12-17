import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { UserFacingError } from "../UserFacingError.ts";
import { profileCommandHint } from "../Util/interactive.ts";
import { AuthError, type AuthProvider } from "./AuthProvider.ts";
import { withLock } from "./Lock.ts";
import { rootDir } from "./Paths.ts";
import * as V0 from "./ProfileMigrationV0.ts";
import { getVault, type VaultError } from "./Vault.ts";

export {
  configFilePath,
  credentialsDirPath,
  profileCredentialsDirPath,
  profileDirPath,
  profileProviderFilePath,
  profilesDirPath,
  rootDir,
} from "./Paths.ts";

/** Config key selecting a directory under `~/.alchemy/profiles`. */
export const ALCHEMY_PROFILE = Config.String("ALCHEMY_PROFILE");

/** Version of the synthesized in-memory manifest returned by readManifest. */
export const PROFILE_MANIFEST_VERSION = 3;

/** Stable format identifier for an individual provider profile document. */
export const PROFILE_FORMAT = "alchemy.profile/v1" as const;

export const DEFAULT_PROFILE_NAME = "default";
export const DEFAULT_PROFILE_ID = "default";

/**
 * The minimum contract shared by provider-owned values. Providers refine this
 * with their own Effect Schema codec. The method is deliberately an open
 * string: adding an auth method never changes Alchemy's storage schema.
 */
export const ProviderConfigSchema = Schema.Record(Schema.String, Schema.Unknown);

export interface ProviderConfig {
  readonly method?: string;
  readonly [key: string]: unknown;
}

/** User-facing, non-secret annotations. Provider schemas may refine it. */
export const ProfileMetadataSchema = Schema.Record(Schema.String, Schema.Unknown);
export type ProfileMetadata = typeof ProfileMetadataSchema.Type;

/**
 * Base on-disk schema. Only this envelope is owned by Alchemy core; the
 * selected AuthProvider decodes `metadata` and `values` with its own schemas.
 */
export const ProviderProfileFileSchema = Schema.StructWithRest(
  Schema.Struct({
    format: Schema.Literal(PROFILE_FORMAT),
    provider: Schema.String,
    metadata: ProfileMetadataSchema,
    values: ProviderConfigSchema,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

export type ProviderProfileFile = typeof ProviderProfileFileSchema.Type;

/** Compose the base envelope with a custom provider's typed schemas. */
export const makeProviderProfileSchema = <Metadata, Values>(
  provider: string,
  metadata: Schema.Codec<Metadata>,
  values: Schema.Codec<Values>,
) =>
  Schema.Struct({
    format: Schema.Literal(PROFILE_FORMAT),
    provider: Schema.Literal(provider),
    metadata,
    values,
  });

/**
 * Aggregate view used by the profile UI. It is synthesized from provider
 * files and is never persisted as a central manifest.
 */
export interface Profile {
  readonly id: string;
  readonly providers: Record<string, ProviderConfig>;
}

export interface ProfileManifest {
  readonly version: typeof PROFILE_MANIFEST_VERSION;
  readonly profiles: Record<string, Profile>;
}

export interface ProfileSelection {
  readonly name: string;
  readonly source: "configuration" | "default";
}

export class ProfileError extends Schema.TaggedError<ProfileError>()("ProfileError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  readonly [UserFacingError] = true;
}

export class MissingProviderConfig extends Schema.TaggedError<MissingProviderConfig>()(
  "MissingProviderConfig",
  {
    provider: Schema.String,
    profileName: Schema.String,
    message: Schema.String,
  },
) {}

export const SuppressMissingProviderConfig = Context.Reference<boolean>(
  "Auth/SuppressMissingProviderConfig",
  { defaultValue: () => false },
);

const emptyManifest = (): ProfileManifest => ({
  version: PROFILE_MANIFEST_VERSION,
  profiles: {
    [DEFAULT_PROFILE_NAME]: { id: DEFAULT_PROFILE_ID, providers: {} },
  },
});

export const createProfileHint = (name?: string) =>
  Effect.map(
    profileCommandHint(`alchemy profile create ${name ?? "<name>"}`),
    (command) => `Run \`${command}\`.`,
  );

const profileNotFound = Effect.fn(function* (name: string) {
  return ProfileError.make({
    message: `Profile '${name}' does not exist. ${yield* createProfileHint(name)}`,
  });
});

export const cannotDeleteDefaultProfile = () =>
  ProfileError.make({
    message: `Cannot delete the built-in '${DEFAULT_PROFILE_NAME}' profile.`,
  });

export const cannotRenameDefaultProfile = () =>
  ProfileError.make({
    message: `Cannot rename the built-in '${DEFAULT_PROFILE_NAME}' profile.`,
  });

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const validateProfileName = (name: string): Effect.Effect<string, ProfileError> =>
  PROFILE_NAME_PATTERN.test(name)
    ? Effect.succeed(name)
    : Effect.fail(
        ProfileError.make({
          message:
            `Invalid profile name '${name}'. Profile names must start with an ASCII letter or number, ` +
            "contain only letters, numbers, '.', '_' or '-', and be at most 64 characters.",
        }),
      );

const validateProviderName = (name: string): Effect.Effect<string, ProfileError> =>
  PROFILE_NAME_PATTERN.test(name)
    ? Effect.succeed(name)
    : Effect.fail(
        ProfileError.make({
          message: `Invalid provider id '${name}'. Provider ids must be safe as filenames.`,
        }),
      );

export interface ProfileStoreService {
  readonly readManifest: Effect.Effect<ProfileManifest, ProfileError | PlatformError>;
  readonly getProfile: (
    name: string,
  ) => Effect.Effect<Profile | undefined, ProfileError | PlatformError>;
  readonly ensureProfile: (name: string) => Effect.Effect<Profile, ProfileError | PlatformError>;
  readonly createProfile: (name: string) => Effect.Effect<void, ProfileError | PlatformError>;
  readonly renameProfile: (
    name: string,
    newName: string,
  ) => Effect.Effect<void, ProfileError | PlatformError>;
  readonly current: Effect.Effect<ProfileSelection, ProfileError | PlatformError>;
  readonly setProviderConfig: (
    profile: string,
    provider: string,
    values: ProviderConfig,
  ) => Effect.Effect<void, ProfileError | PlatformError>;
  readonly deleteProviderConfig: (
    profile: string,
    provider: string,
  ) => Effect.Effect<boolean, ProfileError | PlatformError>;
  readonly deleteProfile: (name: string) => Effect.Effect<boolean, ProfileError | PlatformError>;
  readonly loadProviderConfig: <Config extends { method: string }>(
    auth: AuthProvider<Config>,
    profileName: string,
  ) => Effect.Effect<Config, AuthError | MissingProviderConfig | ProfileError | PlatformError>;
}

export class ProfileStore extends Context.Service<ProfileStore, ProfileStoreService>()(
  "Alchemy::ProfileStore",
) {}

/** A profile's directory in the vault. */
const profileKey = (profile: string) => `profiles/${profile}`;

/** A provider's document in the vault. */
const providerKey = (profile: string, provider: string) =>
  `profiles/${profile}/${provider.toLowerCase()}.json`;

/** A profile's credentials directory in the vault. */
const credentialsKey = (profile: string) => `credentials/${profile}`;

const fromVault = (message: string) => (cause: VaultError) =>
  ProfileError.make({ message: `${message}: ${cause.message}`, cause });

/**
 * Why a document must be left alone when it is in a profile format newer
 * than this alchemy's, or `undefined`.
 */
const newerProfileFormat = (text: string): string | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  return Predicate.hasProperty(json, "format") &&
    typeof json.format === "string" &&
    json.format.startsWith("alchemy.profile/") &&
    json.format !== PROFILE_FORMAT
    ? `it is in a newer format (${json.format}); upgrade alchemy to read it`
    : undefined;
};

export const ProfileStoreLive = Layer.effect(
  ProfileStore,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const random = yield* SecureRandom.SecureRandom;
    const root = yield* rootDir;

    const provideLockServices = <A, E>(
      effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom>,
    ): Effect.Effect<A, E> =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
        Effect.provideService(SecureRandom.SecureRandom, random),
      );

    // Opened on first use: building the layer never starts the coordinator.
    const vault = provideLockServices(getVault);

    const list = (dir: string) =>
      vault.pipe(
        Effect.flatMap((v) => v.list(dir)),
        Effect.mapError(fromVault(`Could not list ${dir}`)),
      );
    const read = (key: string) =>
      vault.pipe(
        Effect.flatMap((v) => v.read(key)),
        Effect.mapError(fromVault(`Could not read ${key}`)),
      );
    const write = (key: string, text: string) =>
      vault.pipe(
        Effect.flatMap((v) => v.write(key, text)),
        Effect.mapError(fromVault(`Could not write ${key}`)),
      );
    const remove = (key: string, recursive = false) =>
      vault.pipe(
        Effect.flatMap((v) => v.remove(key, { recursive })),
        Effect.mapError(fromVault(`Could not remove ${key}`)),
      );
    const rename = (from: string, to: string) =>
      vault.pipe(
        Effect.flatMap((v) => v.rename(from, to)),
        Effect.mapError(fromVault(`Could not move ${from}`)),
      );
    const makeDirectory = (dir: string) =>
      vault.pipe(
        Effect.flatMap((v) => v.makeDirectory(dir)),
        Effect.mapError(fromVault(`Could not create ${dir}`)),
      );
    const exists = (dir: string, name: string) =>
      Effect.map(list(dir), (entries) => entries.some((entry) => entry.name === name));

    const decodeJson = (key: string, text: string) =>
      Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
        Effect.mapError((cause) =>
          ProfileError.make({
            message: `Could not parse '${key}'.`,
            cause,
          }),
        ),
      );

    const stamp = Effect.map(DateTime.now, (now) =>
      DateTime.formatIso(now).replaceAll(":", "-").replaceAll(".", "-"),
    );

    /**
     * Move a document alchemy can read but that is invalid beside itself, so
     * it stops failing every read. Documents alchemy can't read (another key,
     * a newer format) are never moved: they are reported and skipped.
     */
    const backupInvalidProfileFile = (profile: string, file: string, reason: unknown) =>
      provideLockServices(
        withLock(
          "profiles-invalid",
          Effect.gen(function* () {
            // Read again: another process may have replaced it meanwhile.
            const current = yield* readProviderFile(profile, file);
            if (current._tag !== "Invalid") return undefined;
            const key = `${profileKey(profile)}/${file}`;
            const backup = `${key}.invalid-${yield* stamp}.bak`;
            yield* rename(key, backup);
            yield* Effect.logWarning(
              `Invalid profile file '${pathService.join(root, key)}' was backed up to '${pathService.join(root, backup)}' and skipped.`,
              reason,
            );
            return backup;
          }),
        ),
      );

    /** Move an undecodable v0 `profiles.json` aside, under the migration lock already held. */
    const backupLegacyManifest = (reason: unknown) =>
      Effect.gen(function* () {
        const key = "profiles.json";
        const backup = `${key}.invalid-${yield* stamp}.bak`;
        yield* rename(key, backup);
        yield* Effect.logWarning(
          `Invalid profile file '${pathService.join(root, key)}' was backed up to '${pathService.join(root, backup)}' and skipped.`,
          reason,
        );
      });

    const writeProviderFile = (
      profile: string,
      provider: string,
      values: ProviderConfig,
      previous?: ProviderProfileFile,
    ) =>
      Effect.gen(function* () {
        yield* validateProfileName(profile);
        yield* validateProviderName(provider);
        const document: ProviderProfileFile = {
          format: PROFILE_FORMAT,
          provider,
          metadata: previous?.metadata ?? {},
          values,
        };
        yield* makeDirectory(profileKey(profile));
        yield* write(providerKey(profile, provider), JSON.stringify(document, null, 2));
      });

    const readLegacyProviderValues = (profile: string, provider: string, values: ProviderConfig) =>
      Effect.gen(function* () {
        const plan = V0.planSidecar(provider, values);
        if (plan._tag === "Inline") return plan.values;

        for (const candidate of plan.candidates) {
          const key = `${credentialsKey(profile)}/${candidate}.json`;
          const document = yield* read(key);
          if (document._tag === "Missing") continue;
          const decoded = yield* Effect.result(
            document._tag === "Found"
              ? decodeJson(key, document.text).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(ProviderConfigSchema)),
                )
              : Effect.fail(ProfileError.make({ message: document.reason })),
          );
          if (Result.isFailure(decoded)) {
            yield* Effect.logWarning(
              `Could not decode legacy credentials from '${key}'; migrating the manifest values and preserving the sidecar in the v0 backup.`,
              decoded.failure,
            );
            return plan.fallback;
          }
          return V0.mergeSidecar(provider, values, decoded.success);
        }
        return plan.fallback;
      });

    const migrateCentralManifestLocked = provideLockServices(
      withLock(
        "profiles-migrate",
        Effect.gen(function* () {
          yield* makeDirectory(profileKey(DEFAULT_PROFILE_NAME));
          const legacyKey = "profiles.json";
          const legacy = yield* read(legacyKey);
          if (legacy._tag !== "Found") return;
          const jsonResult = yield* Effect.result(decodeJson(legacyKey, legacy.text));
          if (Result.isFailure(jsonResult)) {
            yield* backupLegacyManifest(jsonResult.failure);
            return;
          }
          const header = Schema.decodeUnknownOption(Schema.Struct({ version: Schema.Number }))(
            jsonResult.success,
          );
          // The short-lived centralized versions were never released and do
          // not need a compatibility path. Leave them untouched.
          if (Option.isSome(header) && header.value.version !== 0) return;
          const storedResult = yield* Effect.result(
            Schema.decodeUnknownEffect(V0.V0ManifestSchema)(jsonResult.success),
          );
          if (Result.isFailure(storedResult)) {
            yield* backupLegacyManifest(storedResult.failure);
            return;
          }
          const stored = storedResult.success;
          for (const [name, entry] of Object.entries(stored.profiles)) {
            const validName = yield* Effect.result(validateProfileName(name));
            if (Result.isFailure(validName)) {
              yield* Effect.logWarning(
                `Skipping invalid v0 profile name '${name}'. It remains available in the v0 backup.`,
              );
              continue;
            }
            const providersResult = yield* Effect.result(
              Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))(entry),
            );
            if (Result.isFailure(providersResult)) {
              yield* Effect.logWarning(
                `Skipping invalid v0 profile '${name}'. It remains available in the v0 backup.`,
                providersResult.failure,
              );
              continue;
            }
            yield* makeDirectory(profileKey(name));
            for (const [provider, rawValues] of Object.entries(providersResult.success)) {
              const validProvider = yield* Effect.result(validateProviderName(provider));
              if (Result.isFailure(validProvider)) {
                yield* Effect.logWarning(
                  `Skipping invalid v0 provider name '${provider}' in profile '${name}'. It remains available in the v0 backup.`,
                );
                continue;
              }
              const target = providerKey(name, provider);
              const valuesResult = yield* Effect.result(
                Schema.decodeUnknownEffect(ProviderConfigSchema)(rawValues),
              );
              if (Result.isFailure(valuesResult)) {
                const fallback = V0.undecodableValues(provider);
                if (fallback !== undefined) {
                  if ((yield* read(target))._tag === "Missing") {
                    yield* writeProviderFile(name, provider, fallback);
                  }
                  continue;
                }
                yield* Effect.logWarning(
                  `Skipping invalid v0 provider '${provider}' in profile '${name}'. It remains available in the v0 backup.`,
                  valuesResult.failure,
                );
                continue;
              }
              const values = valuesResult.success;
              if (values.method === "env") continue;
              // Known legacy sidecars become inline provider values.
              const migratedValues = yield* readLegacyProviderValues(name, provider, values);
              if ((yield* read(target))._tag === "Missing") {
                yield* writeProviderFile(name, provider, migratedValues);
              }
            }
          }
          const backup = `.profiles-v0-${yield* stamp}`;
          // Credentials first: until the v0 manifest moves, nothing is sealed,
          // so the backup keeps the original plaintext files.
          if ((yield* list("credentials")).length > 0) {
            // Moved whole, unless it holds a document alchemy must leave
            // where it is; then it stays, and so does everything in it.
            const unreadable = yield* Effect.result(refuseUnreadableTree("credentials"));
            if (Result.isSuccess(unreadable)) {
              yield* rename("credentials", `${backup}/credentials`);
            } else {
              yield* Effect.logWarning(
                `Left ${pathService.join(root, "credentials")} in place: ${unreadable.failure.message}`,
              );
            }
          }
          yield* rename(legacyKey, `${backup}/profiles.json`);
        }),
      ),
    );

    /**
     * Expand the released v0 store and preserve every original file. Checked
     * once per process, on the first profile read, rather than on every read.
     */
    // Cached on success only: a first call that failed (the coordinator, a
    // locked keyring) is tried again by the next one.
    let migrated = false;
    const migrateCentralManifest = Effect.suspend(() =>
      migrated
        ? Effect.void
        : Effect.tap(migrateCentralManifestLocked, () => Effect.sync(() => (migrated = true))),
    );

    /**
     * A provider's document, decoded from its text. `Unreadable` when it is
     * in a newer profile format, which alchemy must leave alone; a failure
     * when it is invalid.
     */
    const decodeProviderFile = (key: string, file: string, text: string) =>
      Effect.gen(function* () {
        const json = yield* decodeJson(key, text);
        // A profile format newer than this alchemy is left alone, not backed up as invalid.
        const newer = newerProfileFormat(text);
        if (newer !== undefined) return { _tag: "Unreadable", reason: newer } as const;
        const decoded = yield* Schema.decodeUnknownEffect(ProviderProfileFileSchema)(json).pipe(
          Effect.mapError((cause) =>
            ProfileError.make({
              message: `Invalid provider profile at '${key}'.`,
              cause,
            }),
          ),
        );
        const filenameProvider = file.slice(0, -".json".length);
        if (decoded.provider.toLowerCase() !== filenameProvider) {
          return yield* ProfileError.make({
            message: `Provider '${decoded.provider}' in '${key}' does not match lowercase filename '${filenameProvider}'.`,
          });
        }
        return { _tag: "Document", file: decoded } as const;
      });

    /**
     * A provider's document. Failing to read it (the coordinator, the key
     * source) fails the call; only a document that was read and doesn't
     * decode is `Invalid`, and only that one is ever moved aside.
     */
    const readProviderFile = (profile: string, file: string) =>
      Effect.gen(function* () {
        const key = `${profileKey(profile)}/${file}`;
        const document = yield* read(key);
        if (document._tag !== "Found") return document;
        const decoded = yield* Effect.result(decodeProviderFile(key, file, document.text));
        return Result.isFailure(decoded)
          ? ({ _tag: "Invalid", error: decoded.failure } as const)
          : decoded.success;
      });

    /** One profile's providers. Fails when its documents can't be read at all. */
    const readProfile = (name: string) =>
      Effect.gen(function* () {
        const providers: Record<string, ProviderConfig> = {};
        for (const file of yield* list(profileKey(name))) {
          if (file.kind !== "file" || !file.name.endsWith(".json")) continue;
          const result = yield* readProviderFile(name, file.name);
          if (result._tag !== "Document") {
            if (result._tag === "Invalid") {
              yield* backupInvalidProfileFile(name, file.name, result.error);
            } else if (result._tag === "Unreadable") {
              yield* Effect.logWarning(
                `Skipping '${pathService.join(root, "profiles", name, file.name)}': ${result.reason}. It was left as it is.`,
              );
            }
            continue;
          }
          providers[result.file.provider] = result.file.values;
        }
        return providers;
      });

    /** The profiles with a directory in the store. */
    const storedProfileNames = Effect.map(list("profiles"), (entries) =>
      entries
        .filter((entry) => entry.kind === "directory" && PROFILE_NAME_PATTERN.test(entry.name))
        .map((entry) => entry.name),
    );

    /**
     * Every profile. One whose documents can't be read (its key is in a
     * locked keyring) is listed without providers, with a warning, so it
     * never hides the others.
     */
    const readManifest = Effect.gen(function* () {
      yield* migrateCentralManifest;
      const manifest = emptyManifest();
      for (const name of yield* storedProfileNames) {
        const providers = yield* Effect.result(readProfile(name));
        if (Result.isFailure(providers)) {
          yield* Effect.logWarning(
            `Could not read profile '${name}': ${providers.failure.message}`,
          );
        }
        manifest.profiles[name] = {
          id: name,
          providers: Result.isSuccess(providers) ? providers.success : {},
        };
      }
      return manifest;
    });

    /** One profile, reading only its own documents. */
    const getProfile = (name: string) =>
      Effect.gen(function* () {
        yield* validateProfileName(name);
        yield* migrateCentralManifest;
        if (!(yield* storedProfileNames).includes(name)) return emptyManifest().profiles[name];
        return { id: name, providers: yield* readProfile(name) };
      });

    const ensureProfile = (name: string) =>
      getProfile(name).pipe(
        Effect.flatMap((profile) =>
          profile === undefined
            ? Effect.flatMap(profileNotFound(name), Effect.fail)
            : Effect.succeed(profile),
        ),
      );

    const createProfile = (name: string) =>
      validateProfileName(name).pipe(
        Effect.flatMap(() =>
          provideLockServices(
            withLock(
              "profiles",
              Effect.gen(function* () {
                const existing = (yield* readManifest).profiles[name];
                if (existing !== undefined) {
                  return yield* ProfileError.make({
                    message: `Profile '${name}' already exists.`,
                  });
                }
                yield* makeDirectory(profileKey(name));
              }),
            ),
          ),
        ),
      );

    const renameProfile = (name: string, newName: string) =>
      Effect.gen(function* () {
        if (name === DEFAULT_PROFILE_NAME) {
          return yield* cannotRenameDefaultProfile();
        }
        yield* validateProfileName(name);
        yield* validateProfileName(newName);
        yield* provideLockServices(
          withLock(
            "profiles",
            Effect.gen(function* () {
              const manifest = yield* readManifest;
              if (manifest.profiles[name] === undefined) {
                return yield* ProfileError.make({
                  message: `Profile '${name}' does not exist.`,
                });
              }
              if (manifest.profiles[newName] !== undefined) {
                return yield* ProfileError.make({
                  message: `Profile '${newName}' already exists.`,
                });
              }
              yield* rename(profileKey(name), profileKey(newName));
              if (yield* exists("credentials", name)) {
                yield* rename(credentialsKey(name), credentialsKey(newName));
              }
            }),
          ),
        );
      });

    const current: Effect.Effect<ProfileSelection, ProfileError | PlatformError> = Effect.gen(
      function* () {
        const configured = yield* Config.option(ALCHEMY_PROFILE).pipe(
          Effect.mapError((cause) =>
            ProfileError.make({
              message: "Could not resolve ALCHEMY_PROFILE.",
              cause,
            }),
          ),
        );
        if (Option.isSome(configured)) {
          return {
            name: yield* validateProfileName(configured.value),
            source: "configuration" as const,
          };
        }
        return { name: DEFAULT_PROFILE_NAME, source: "default" as const };
      },
    );

    const setProviderConfig = (profile: string, provider: string, values: ProviderConfig) =>
      Effect.gen(function* () {
        yield* validateProfileName(profile);
        yield* validateProviderName(provider);
        yield* provideLockServices(
          withLock(
            "profiles",
            Effect.gen(function* () {
              if ((yield* readManifest).profiles[profile] === undefined) {
                return yield* Effect.flatMap(profileNotFound(profile), Effect.fail);
              }
              const key = providerKey(profile, provider);
              let previous: ProviderProfileFile | undefined;
              const file = `${provider.toLowerCase()}.json`;
              const result = yield* readProviderFile(profile, file);
              if (result._tag === "Document") {
                previous = result.file;
              } else if (result._tag === "Invalid") {
                yield* backupInvalidProfileFile(profile, file, result.error);
              } else if (result._tag === "Unreadable") {
                return yield* ProfileError.make({
                  message: `Refusing to replace '${pathService.join(root, key)}': ${result.reason}.`,
                });
              }
              yield* writeProviderFile(profile, provider, values, previous);
            }),
          ),
        );
      });

    /**
     * Fail when any of `files` is a document alchemy must leave alone: the
     * vault guards its own envelopes, this guards newer profile formats.
     */
    const refuseUnreadable = (profile: string, files: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        for (const file of files) {
          const result = yield* readProviderFile(profile, file);
          if (result._tag === "Unreadable") {
            return yield* ProfileError.make({
              message: `Refusing to remove '${pathService.join(root, profileKey(profile), file)}': ${result.reason}. Remove it yourself if you mean to.`,
            });
          }
        }
      });

    /**
     * Fail when any document under `dir`, at any depth, is one alchemy must
     * leave alone. Checked for every tree before a delete removes anything.
     */
    const refuseUnreadableTree = (dir: string): Effect.Effect<void, ProfileError> =>
      Effect.gen(function* () {
        for (const entry of yield* list(dir)) {
          const key = `${dir}/${entry.name}`;
          if (entry.kind === "directory") {
            yield* refuseUnreadableTree(key);
          } else if (entry.name.endsWith(".json")) {
            const document = yield* read(key);
            const reason =
              document._tag === "Unreadable"
                ? document.reason
                : document._tag === "Found"
                  ? newerProfileFormat(document.text)
                  : undefined;
            if (reason !== undefined) {
              return yield* ProfileError.make({
                message: `Refusing to remove '${pathService.join(root, key)}': ${reason}. Remove it yourself if you mean to.`,
              });
            }
          }
        }
      });

    const deleteProviderConfig = (profile: string, provider: string) =>
      Effect.gen(function* () {
        yield* validateProfileName(profile);
        yield* validateProviderName(provider);
        return yield* provideLockServices(
          withLock(
            "profiles",
            Effect.gen(function* () {
              yield* refuseUnreadable(profile, [`${provider.toLowerCase()}.json`]);
              return yield* remove(providerKey(profile, provider));
            }),
          ),
        );
      });

    const deleteProfile = (name: string): Effect.Effect<boolean, ProfileError | PlatformError> =>
      Effect.gen(function* () {
        yield* validateProfileName(name);
        if (name === DEFAULT_PROFILE_NAME) {
          return yield* cannotDeleteDefaultProfile();
        }
        return yield* provideLockServices(
          withLock(
            "profiles",
            Effect.gen(function* () {
              if (!(yield* exists("profiles", name))) return false;
              const files = (yield* list(profileKey(name)))
                .filter((entry) => entry.kind === "file" && entry.name.endsWith(".json"))
                .map((entry) => entry.name);
              yield* refuseUnreadable(name, files);
              yield* refuseUnreadableTree(profileKey(name));
              yield* refuseUnreadableTree(credentialsKey(name));
              yield* remove(credentialsKey(name), true);
              yield* remove(profileKey(name), true);
              return true;
            }),
          ),
        );
      });

    const loadProviderConfig = <Config extends { method: string }>(
      auth: AuthProvider<Config>,
      profileName: string,
    ) =>
      Effect.gen(function* () {
        const existing = yield* ensureProfile(profileName);
        const stored = existing.providers[auth.name];
        if (stored !== undefined) {
          return yield* auth.decodeConfig(profileName, stored);
        }
        if (yield* SuppressMissingProviderConfig) {
          return yield* MissingProviderConfig.make({
            provider: auth.name,
            profileName,
            message: `Provider '${auth.name}' is not configured in profile '${profileName}'.`,
          });
        }
        const command = yield* profileCommandHint(
          `alchemy profile edit --profile ${profileName} --add ${auth.name}`,
        );
        return yield* AuthError.make({
          message: `Provider '${auth.name}' is not configured in profile '${profileName}'. Run \`${command}\`.`,
        });
      });

    return {
      readManifest,
      getProfile,
      ensureProfile,
      createProfile,
      renameProfile,
      current,
      setProviderConfig,
      deleteProviderConfig,
      deleteProfile,
      loadProviderConfig,
    } satisfies ProfileStoreService;
  }),
);

/**
 * Re-read a provider's stored configuration, failing only with
 * {@link AuthError}. Silent refreshes rotate single-use refresh tokens, so
 * {@link AuthProvider.read}/{@link AuthProvider.details} take this effect and
 * run it under the profile's credentials lock instead of a config read before
 * it.
 */
export const reloadProviderConfig = <Config extends { method: string }>(
  store: ProfileStoreService,
  auth: AuthProvider<Config>,
  profileName: string,
): Effect.Effect<Config, AuthError> =>
  store.loadProviderConfig(auth, profileName).pipe(
    Effect.mapError((cause) =>
      cause._tag === "AuthError"
        ? cause
        : AuthError.make({
            message: `Could not reload ${auth.name} configuration for profile '${profileName}'.`,
            cause,
          }),
    ),
  );

/** The name of the currently selected profile. */
export const currentProfileName: Effect.Effect<string, ProfileError | PlatformError, ProfileStore> =
  ProfileStore.use((store) => store.current).pipe(Effect.map((selection) => selection.name));
