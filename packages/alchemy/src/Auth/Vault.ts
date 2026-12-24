import * as Config from "effect/Config";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { UserFacingError } from "../UserFacingError.ts";
import { writeFileAtomic } from "../Util/AtomicFile.ts";
import { profileRole } from "../Util/GlobalInstall.ts";
import {
  coordinatorServices,
  KeySourceError,
  type KeySpec,
  keySpecFor,
  openKeySource,
  profileBackends,
  type ProfilesConfig,
  readConfig,
  writeConfig,
} from "./KeySource.ts";
import { withLock } from "./Lock.ts";
import { rootDir } from "./Paths.ts";
import {
  classify,
  envelopeKid,
  generateKeyBytes,
  importKey,
  type ProfileKey,
  seal,
  SealError,
  unseal,
} from "./Seal.ts";

/**
 * Profiles and credentials as documents: UTF-8 strings under keys that are
 * relative paths (`profiles/testing/cloudflare.json`). The profile and
 * credentials stores are built on a {@link Vault}, which is one of:
 *
 * - **sealed**, in the coordinator (and a checkout of alchemy): documents
 *   are sealed with the profile key and kept in a {@link DocumentStore}
 *   (`~/.alchemy` itself, or a plugin's backend);
 * - **remote**, in a project's copy of alchemy: every call goes to the
 *   coordinator over stdio (see `Coordinator.ts`);
 * - **memory**, in a project's copy in CI: profiles don't exist there, and
 *   credential caches last for the process.
 */
export class VaultError extends Data.TaggedError("VaultError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {
  readonly [UserFacingError] = true;
}

export interface DocumentEntry {
  readonly name: string;
  readonly kind: "file" | "directory";
}

/** A failure a backend reports: any tagged error with a message for the user. */
export type DocumentFailure = { readonly _tag: string; readonly message: string };

/**
 * Where documents are kept, as given: a backend never sees plaintext unless
 * a document predates sealing. Keys are relative POSIX paths.
 */
export interface DocumentStore {
  /** The entries directly under `dir`. A directory that doesn't exist is empty. */
  readonly list: (dir: string) => Effect.Effect<ReadonlyArray<DocumentEntry>, DocumentFailure>;
  /** `undefined` when there is no document at `key`. */
  readonly read: (key: string) => Effect.Effect<string | undefined, DocumentFailure>;
  readonly write: (key: string, text: string) => Effect.Effect<void, DocumentFailure>;
  /** Whether there was anything to remove. `recursive` removes a directory. */
  readonly remove: (
    key: string,
    options?: { readonly recursive?: boolean },
  ) => Effect.Effect<boolean, DocumentFailure>;
  /** Move a document or a directory. */
  readonly rename: (from: string, to: string) => Effect.Effect<void, DocumentFailure>;
  readonly makeDirectory: (dir: string) => Effect.Effect<void, DocumentFailure>;
}

/** A document read through the vault. */
export type VaultRead =
  | { readonly _tag: "Found"; readonly text: string }
  | { readonly _tag: "Missing" }
  /**
   * There is a document, and alchemy must leave it alone: sealed with
   * another key, or in a newer format. Never overwritten or backed up.
   */
  | { readonly _tag: "Unreadable"; readonly reason: string };

export interface Vault {
  readonly list: (dir: string) => Effect.Effect<ReadonlyArray<DocumentEntry>, VaultError>;
  readonly read: (key: string) => Effect.Effect<VaultRead, VaultError>;
  readonly write: (key: string, text: string) => Effect.Effect<void, VaultError>;
  readonly remove: (
    key: string,
    options?: { readonly recursive?: boolean },
  ) => Effect.Effect<boolean, VaultError>;
  readonly rename: (from: string, to: string) => Effect.Effect<void, VaultError>;
  readonly makeDirectory: (dir: string) => Effect.Effect<void, VaultError>;
}

/** Reject keys that could leave the store: absolute, `..`, empty segments, backslashes. */
export const validateKey = (key: string): Effect.Effect<string, VaultError> =>
  key !== "" &&
  !key.startsWith("/") &&
  !key.includes("\\") &&
  key.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
    ? Effect.succeed(key)
    : Effect.fail(new VaultError({ message: `Invalid document key '${key}'.` }));

const toVaultError = (message: string) => (cause: unknown) =>
  cause instanceof VaultError
    ? cause
    : new VaultError({
        message: Predicate.hasProperty(cause, "message")
          ? `${message}: ${String(cause.message)}`
          : message,
        cause,
      });

/** Documents as files under `root`, readable only by you. */
export const fileStore = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = (key: string) => path.join(root, ...key.split("/"));
    const makeDirectory = (dir: string) =>
      fs.makeDirectory(dir, { recursive: true }).pipe(Effect.andThen(fs.chmod(dir, 0o700)));
    return {
      list: (dir) =>
        Effect.gen(function* () {
          const directory = file(dir);
          const names = yield* fs
            .readDirectory(directory)
            .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
          const entries: DocumentEntry[] = [];
          for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
            const info = yield* Effect.result(fs.stat(path.join(directory, name)));
            if (Result.isFailure(info)) continue;
            if (info.success.type === "Directory") entries.push({ name, kind: "directory" });
            else if (info.success.type === "File") entries.push({ name, kind: "file" });
          }
          return entries;
        }),
      read: (key) =>
        fs
          .readFileString(file(key))
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined)),
      write: (key, text) =>
        Effect.gen(function* () {
          yield* makeDirectory(path.dirname(file(key)));
          yield* writeFileAtomic(fs, file(key), text, 0o600);
        }),
      remove: (key, options) =>
        Effect.gen(function* () {
          if (!(yield* fs.exists(file(key)))) return false;
          yield* fs.remove(file(key), { recursive: options?.recursive ?? false });
          return true;
        }),
      rename: (from, to) =>
        Effect.gen(function* () {
          yield* makeDirectory(path.dirname(file(to)));
          yield* fs.rename(file(from), file(to));
        }),
      makeDirectory: (dir) => makeDirectory(file(dir)),
    } satisfies DocumentStore;
  });

/** Documents in memory, for this process only. */
export const memoryStore = (): DocumentStore => {
  const documents = new Map<string, string>();
  const directories = new Set<string>();
  const under = (dir: string) => (key: string) => key.startsWith(`${dir}/`);
  return {
    list: (dir) =>
      Effect.sync(() => {
        const entries = new Map<string, DocumentEntry["kind"]>();
        for (const key of [...documents.keys(), ...directories].filter(under(dir))) {
          const [name, ...rest] = key.slice(dir.length + 1).split("/");
          if (name === undefined) continue;
          if (rest.length > 0 || directories.has(`${dir}/${name}`)) entries.set(name, "directory");
          else entries.set(name, "file");
        }
        return [...entries]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, kind]) => ({ name, kind }));
      }),
    read: (key) => Effect.sync(() => documents.get(key)),
    write: (key, text) => Effect.sync(() => void documents.set(key, text)),
    remove: (key, options) =>
      Effect.sync(() => {
        let removed = documents.delete(key);
        if (options?.recursive) {
          removed = directories.delete(key) || removed;
          for (const other of Array.from(documents.keys()).filter(under(key))) {
            documents.delete(other);
            removed = true;
          }
          for (const other of Array.from(directories).filter(under(key))) {
            directories.delete(other);
          }
        }
        return removed;
      }),
    rename: (from, to) =>
      Effect.sync(() => {
        for (const key of Array.from(documents.keys())) {
          if (key === from || under(from)(key)) {
            documents.set(`${to}${key.slice(from.length)}`, documents.get(key)!);
            documents.delete(key);
          }
        }
        for (const key of Array.from(directories)) {
          if (key === from || under(from)(key)) {
            directories.add(`${to}${key.slice(from.length)}`);
            directories.delete(key);
          }
        }
      }),
    makeDirectory: (dir) => Effect.sync(() => void directories.add(dir)),
  };
};

/** A vault over a store that holds plaintext as given: memory in CI, tests. */
export const plainVault = (store: DocumentStore): Vault => ({
  list: (dir) => store.list(dir).pipe(Effect.mapError(toVaultError(`Could not list ${dir}`))),
  read: (key) =>
    store.read(key).pipe(
      Effect.map((text): VaultRead =>
        text === undefined ? { _tag: "Missing" } : { _tag: "Found", text },
      ),
      Effect.mapError(toVaultError(`Could not read ${key}`)),
    ),
  write: (key, text) =>
    store.write(key, text).pipe(Effect.mapError(toVaultError(`Could not write ${key}`))),
  remove: (key, options) =>
    store.remove(key, options).pipe(Effect.mapError(toVaultError(`Could not remove ${key}`))),
  rename: (from, to) =>
    store.rename(from, to).pipe(Effect.mapError(toVaultError(`Could not move ${from}`))),
  makeDirectory: (dir) =>
    store.makeDirectory(dir).pipe(Effect.mapError(toVaultError(`Could not create ${dir}`))),
});

type VaultServices = FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom;

/** Held while the profile key is created or moved. */
export const KEY_LOCK = "profiles-key";

/** Held while documents change. */
const DOCUMENTS_LOCK = "profiles-documents";

/** A v0 `profiles.json`, the one the profile store migrates. */
const isV0Manifest = (text: string) => {
  try {
    const json: unknown = JSON.parse(text);
    return Predicate.hasProperty(json, "version") && json.version === 0;
  } catch {
    return false;
  }
};

/** The top-level directories that hold sealed documents. */
const SEALED_ROOTS = ["profiles", "credentials"];

/**
 * Keys the coordinator's vault serves: profiles, credentials and the v0
 * migration's files. Never the key file or anything else under the home.
 */
const validateVaultKey = (key: string) =>
  Effect.flatMap(validateKey(key), (valid) => {
    const [root = ""] = valid.split("/");
    return SEALED_ROOTS.includes(root) ||
      valid.startsWith("profiles.json") ||
      root.startsWith(".profiles-v0-")
      ? Effect.succeed(valid)
      : Effect.fail(new VaultError({ message: `'${key}' is not a profile document.` }));
  });

/**
 * Where a sealed document is kept: `cloudflare.json` is stored as
 * `cloudflare.sealed`. Older copies of alchemy read every `.json` in a
 * profile and move one they can't parse aside as invalid; under another
 * name they never see it. A `.json` beside it is plaintext, from before
 * sealing or from an older copy, and is sealed in its place.
 */
const sealedName = (key: string) => (key.endsWith(".json") ? `${key.slice(0, -5)}.sealed` : key);

/** The documents a store holds under the sealed roots, by their stored names. */
const storedDocuments = (store: DocumentStore, roots: ReadonlyArray<string> = SEALED_ROOTS) =>
  Effect.gen(function* () {
    const keys: string[] = [];
    const walk = (dir: string): Effect.Effect<void, DocumentFailure> =>
      Effect.gen(function* () {
        for (const entry of yield* store.list(dir)) {
          const key = `${dir}/${entry.name}`;
          if (entry.kind === "directory") yield* walk(key);
          else if (entry.name.endsWith(".json") || entry.name.endsWith(".sealed")) keys.push(key);
        }
      });
    for (const root of roots) yield* walk(root);
    return keys;
  });

/**
 * The profile a document belongs to: `profiles/<profile>/…` and
 * `credentials/<profile>/…`. Every other document (the v0 manifest and its
 * backups) belongs to none and is never sealed.
 */
export const ownerOf = (key: string): string | undefined => {
  const [root, profile, ...rest] = key.split("/");
  return SEALED_ROOTS.includes(root ?? "") && profile !== undefined && rest.length > 0
    ? profile
    : undefined;
};

/** A profile's directory under one of the sealed roots: `profiles/<profile>`. */
const profileRootOf = (key: string): string | undefined => {
  const [root, profile, ...rest] = key.split("/");
  return SEALED_ROOTS.includes(root ?? "") && profile !== undefined && rest.length === 0
    ? profile
    : undefined;
};

/** Where one profile's key lives. */
export interface ProfileKeySource {
  readonly name: string;
  readonly read: Effect.Effect<Uint8Array | undefined, KeySourceError>;
  /** Absent for a read-only source. */
  readonly write?: (key: Uint8Array) => Effect.Effect<void, KeySourceError>;
  /** Forget the key, once no document is sealed with it. */
  readonly remove?: Effect.Effect<void, KeySourceError>;
  /**
   * Keep this profile's key where `from`'s is kept, when `from` has a
   * source of its own: a renamed profile's key stays in its place.
   */
  readonly inherit?: (from: string) => Effect.Effect<void, KeySourceError>;
}

/**
 * The coordinator's vault: each profile's documents sealed with that
 * profile's own key, kept in `store`. A key is loaded on the first document
 * that needs it.
 *
 * - A source that errors fails the call; it never stands for "no key".
 * - A new key is generated only when the source holds none and none of the
 *   profile's documents are sealed, so a lost key is never silently replaced.
 * - A document sealed with another key, or in a newer format, reads as
 *   `Unreadable`; writing over it or removing it is refused.
 * - Renaming a profile takes its key along; deleting it forgets the key.
 */
export const sealedVault = (
  store: DocumentStore,
  keySourceFor: (profile: string) => ProfileKeySource,
) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<VaultServices>();

    /** Whether any document of `profile`'s is sealed, under either root. */
    const sealedDocumentExists = (profile: string) =>
      Effect.gen(function* () {
        const walk = (dir: string): Effect.Effect<boolean, DocumentFailure> =>
          Effect.gen(function* () {
            for (const entry of yield* store.list(dir)) {
              const key = `${dir}/${entry.name}`;
              if (entry.kind === "directory") {
                if (yield* walk(key)) return true;
                continue;
              }
              if (entry.name.endsWith(".sealed")) return true;
              const text = yield* store.read(key);
              if (text !== undefined && classify(text)._tag !== "plain") return true;
            }
            return false;
          });
        for (const root of SEALED_ROOTS) if (yield* walk(`${root}/${profile}`)) return true;
        return false;
      });

    const sameKey = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

    /**
     * Generate a profile's first key. Under the key lock, so two processes
     * starting at once can't each create a key and seal a document with it;
     * the source is read again inside the lock.
     */
    const createKey = (profile: string) => {
      const source = keySourceFor(profile);
      return withLock(
        KEY_LOCK,
        Effect.gen(function* () {
          const existing = yield* source.read;
          if (existing !== undefined) return existing;
          if (yield* sealedDocumentExists(profile)) {
            return yield* new VaultError({
              message:
                `The key source '${source.name}' holds no key for profile '${profile}', but its sealed documents exist. ` +
                "Restore the key there (unlock the keyring if it is there), or set where it is under `keys` in config.json.",
            });
          }
          if (source.write === undefined) {
            return yield* new VaultError({
              message:
                `The key source '${source.name}' holds no key for profile '${profile}' and is read-only. ` +
                `Put a key there (\`alchemy profile key export --profile ${profile}\` prints the current one).`,
            });
          }
          const bytes = yield* generateKeyBytes;
          yield* source.write(bytes);
          // Read back, so a source that silently drops writes fails here, not later.
          const stored = yield* source.read;
          if (stored === undefined || !sameKey(stored, bytes)) {
            return yield* new VaultError({
              message: `The key source '${source.name}' did not keep the new key for profile '${profile}'.`,
            });
          }
          return bytes;
        }),
      ).pipe(Effect.provideContext(services));
    };

    // Cached on success only: a locked keyring can be unlocked and retried.
    const cachedKeys = new Map<string, ProfileKey>();
    const key = (profile: string): Effect.Effect<ProfileKey, VaultError> =>
      Effect.suspend(() => {
        const cached = cachedKeys.get(profile);
        if (cached !== undefined) return Effect.succeed(cached);
        return Effect.gen(function* () {
          const existing = yield* keySourceFor(profile).read;
          const loaded = yield* importKey(existing ?? (yield* createKey(profile)));
          cachedKeys.set(profile, loaded);
          return loaded;
        }).pipe(Effect.mapError(toVaultError(`Could not load the key for profile '${profile}'`)));
      });

    /**
     * The key to seal with, read from its source again rather than the
     * cache: another process may have deleted the profile and made it a new
     * key since this one loaded it.
     */
    const freshKey = (profile: string) =>
      Effect.suspend(() => {
        cachedKeys.delete(profile);
        return key(profile);
      });

    /**
     * Why `kid` looks like the wrong key for `profile`: its documents are
     * sealed, none with `kid`. Sealing more with it would split the profile
     * across two keys, and restoring the right one would then lose those.
     * `undefined` when `kid` is fine.
     */
    const wrongKey = (profile: string, kid: string, options?: { readonly all?: boolean }) =>
      Effect.gen(function* () {
        const kids = new Set<string | undefined>();
        for (const stored of yield* storedDocuments(store, [
          `profiles/${profile}`,
          `credentials/${profile}`,
        ])) {
          const text = yield* store.read(stored);
          if (text === undefined) continue;
          const kind = classify(text);
          if (kind._tag === "sealed") kids.add(envelopeKid(kind.envelope));
          // A newer format's key can't be told: under `all`, it doesn't fit.
          else if (kind._tag === "unknown" && options?.all)
            kids.add(`${kind.format} (newer format)`);
        }
        const fits = options?.all ? kids.size === 1 && kids.has(kid) : kids.has(kid);
        if (kids.size === 0 || fits) return undefined;
        return (
          `the documents of profile '${profile}' are sealed with ${[...kids].map((k) => k ?? "unnamed").join(", ")}, ` +
          `and the key its source holds is ${kid}. Restore the right key there, or set where it is under \`keys\` in config.json` +
          ([...kids].some((k) => k?.endsWith("(newer format)"))
            ? "; upgrade alchemy to read a newer format"
            : "")
        );
      }).pipe(Effect.mapError(toVaultError(`Could not check the keys of profile '${profile}'`)));

    /**
     * Give `to` the key `from`'s documents are sealed with, before they move
     * there. Reads the sources directly: the caller holds the documents lock,
     * and this takes the key lock.
     */
    const carryKey = (from: string, to: string) =>
      withLock(
        KEY_LOCK,
        Effect.gen(function* () {
          // The new name keeps the old one's own key source, documents or not.
          const inherit = keySourceFor(to).inherit;
          if (inherit !== undefined) yield* inherit(from);
          if (!(yield* sealedDocumentExists(from))) return;
          const held = yield* keySourceFor(from).read;
          if (held === undefined) {
            return yield* new VaultError({
              message: `There is no key for profile '${from}', so its sealed documents can't move to '${to}'.`,
            });
          }
          // Carry only the key the documents are sealed with: `auto` prefers
          // a key file, which could be a stale copy beside the right key.
          // Every document, not just one: the old key is forgotten after.
          const wrong = yield* wrongKey(from, (yield* importKey(held)).kid, { all: true });
          if (wrong !== undefined) {
            return yield* new VaultError({ message: `Nothing was moved: ${wrong}.` });
          }
          const target = keySourceFor(to);
          const existing = yield* target.read;
          if (existing !== undefined) {
            if (sameKey(existing, held)) return;
            return yield* new VaultError({
              message:
                `The key source '${target.name}' already holds a different key for profile '${to}'. ` +
                "Nothing was moved; remove that key yourself if it is not needed.",
            });
          }
          if (target.write === undefined) {
            return yield* new VaultError({
              message: `The key source '${target.name}' is read-only; put the key for profile '${from}' there for '${to}' first.`,
            });
          }
          yield* target.write(held);
          const stored = yield* target.read;
          if (stored === undefined || !sameKey(stored, held)) {
            return yield* new VaultError({
              message: `The key source '${target.name}' did not keep the key for profile '${to}'.`,
            });
          }
        }),
      ).pipe(Effect.provideContext(services));

    /** Forget a profile's key once none of its documents are sealed. */
    const forgetKeyIfUnused = (profile: string) =>
      withLock(
        KEY_LOCK,
        Effect.gen(function* () {
          if (yield* sealedDocumentExists(profile)) return;
          cachedKeys.delete(profile);
          const remove = keySourceFor(profile).remove;
          if (remove !== undefined) yield* remove;
        }),
      ).pipe(Effect.provideContext(services));

    const open = (key_: string, text: string) =>
      Effect.gen(function* () {
        const kind = classify(text);
        if (kind._tag === "plain") return { _tag: "Found", text } satisfies VaultRead;
        if (kind._tag === "unknown") {
          return {
            _tag: "Unreadable",
            reason: `it is in a newer format (${kind.format}); upgrade alchemy to read it`,
          } satisfies VaultRead;
        }
        const profile = ownerOf(key_);
        if (profile === undefined) {
          return {
            _tag: "Unreadable",
            reason: "it is sealed but belongs to no profile",
          } satisfies VaultRead;
        }
        const kid = envelopeKid(kind.envelope);
        let profileKey = yield* key(profile);
        // Another process may have recreated the profile with a new key
        // since this one cached the old: look again before giving up.
        if (kid !== profileKey.kid) profileKey = yield* freshKey(profile);
        if (kid !== profileKey.kid) {
          return {
            _tag: "Unreadable",
            reason: `it is sealed with another key (${kid ?? "unnamed"}; the current key is ${profileKey.kid})`,
          } satisfies VaultRead;
        }
        const plain = yield* Effect.result(unseal(profileKey, kind.envelope));
        if (Result.isFailure(plain)) {
          return {
            _tag: "Unreadable",
            reason: `it could not be unsealed: ${plain.failure.message}`,
          } satisfies VaultRead;
        }
        return { _tag: "Found", text: plain.success } satisfies VaultRead;
      }).pipe(Effect.mapError(toVaultError(`Could not read ${key_}`)));

    /** A stored document, opened; `undefined` when there is none. */
    const openStored = (stored: string) =>
      Effect.gen(function* () {
        const text = yield* store
          .read(stored)
          .pipe(Effect.mapError(toVaultError(`Could not read ${stored}`)));
        return text === undefined ? undefined : yield* open(stored, text);
      });

    /**
     * Every change to documents, sealing included, holds one lock, so a
     * check and the write that follows it can't interleave with another
     * process's.
     */
    const locked = <A, E>(effect: Effect.Effect<A, E>) =>
      withLock(DOCUMENTS_LOCK, effect).pipe(Effect.provideContext(services));

    /** Both stored forms of a document: plaintext `.json` first, then sealed. */
    const storedForms = (key_: string) =>
      key_.endsWith(".json") ? [key_, sealedName(key_)] : [key_];

    /**
     * A plaintext `.json` beside a `.sealed` one: an older copy of alchemy
     * wrote it after sealing. Which is current can't be told, so neither is
     * read, replaced or removed until the user removes one.
     */
    const conflictAt = (key_: string) =>
      Effect.gen(function* () {
        if (!key_.endsWith(".json")) return undefined;
        const plain = yield* store.read(key_);
        if (plain === undefined) return undefined;
        const sealedText = yield* store.read(sealedName(key_));
        return sealedText === undefined
          ? undefined
          : `both ${key_} (plaintext, written by an older alchemy) and ${sealedName(key_)} exist; remove the one you don't want`;
      }).pipe(Effect.mapError(toVaultError(`Could not read ${key_}`)));

    const read = (key_: string) =>
      Effect.gen(function* () {
        yield* validateVaultKey(key_);
        yield* ensureSealed(ownerOf(key_));
        const conflict = yield* conflictAt(key_);
        if (conflict !== undefined)
          return { _tag: "Unreadable", reason: conflict } satisfies VaultRead;
        for (const stored of storedForms(key_)) {
          const document = yield* openStored(stored);
          if (document !== undefined) return document;
        }
        return { _tag: "Missing" } satisfies VaultRead;
      });

    /** The stored documents at `key_` that alchemy must leave alone. */
    const unreadableAt = (stored: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const found: string[] = [];
        for (const document of stored) {
          const conflict = yield* conflictAt(document);
          if (conflict !== undefined) {
            found.push(`${document} (${conflict})`);
            continue;
          }
          const opened = yield* openStored(document);
          if (opened?._tag === "Unreadable") found.push(`${document} (${opened.reason})`);
        }
        return found;
      });

    const write = (key_: string, text: string) =>
      Effect.andThen(
        validateVaultKey(key_).pipe(Effect.andThen(ensureSealed(ownerOf(key_)))),
        locked(
          Effect.gen(function* () {
            yield* validateVaultKey(key_);
            const unreadable = yield* unreadableAt(storedForms(key_));
            if (unreadable.length > 0) {
              return yield* new VaultError({
                message: `Refusing to overwrite ${unreadable.join(", ")}.`,
              });
            }
            const profile = ownerOf(key_);
            if (profile === undefined) {
              return yield* new VaultError({ message: `'${key_}' belongs to no profile.` });
            }
            const profileKey = yield* freshKey(profile);
            const wrong = yield* wrongKey(profile, profileKey.kid);
            if (wrong !== undefined) {
              return yield* new VaultError({ message: `Refusing to write ${key_}: ${wrong}.` });
            }
            const sealed = yield* seal(profileKey, text).pipe(
              Effect.mapError(toVaultError(`Could not seal ${key_}`)),
            );
            yield* store
              .write(sealedName(key_), sealed)
              .pipe(Effect.mapError(toVaultError(`Could not write ${key_}`)));
            if (sealedName(key_) !== key_) {
              yield* store
                .remove(key_)
                .pipe(Effect.mapError(toVaultError(`Could not remove ${key_}`)));
            }
          }),
        ),
      );

    /**
     * Seal a profile's plaintext `.json` documents in place, as `.sealed`,
     * the first time the profile is used. A profile whose key can't be
     * loaded fails only the calls that touch it, and is tried again on the
     * next one.
     */
    const sealedProfiles = new Set<string>();
    const ensureSealed = (profile: string | undefined) =>
      profile === undefined || sealedProfiles.has(profile)
        ? Effect.void
        : locked(
            Effect.gen(function* () {
              // A v0 store not yet migrated: the migration keeps its original
              // files, unsealed, in its backup, and writes what it migrates sealed.
              const legacy = yield* store.read("profiles.json");
              if (legacy !== undefined && isV0Manifest(legacy)) return;
              const roots = SEALED_ROOTS.map((root) => `${root}/${profile}`);
              const plaintext: string[] = [];
              for (const stored of yield* storedDocuments(store, roots)) {
                if (!stored.endsWith(".json")) continue;
                const text = yield* store.read(stored);
                if (text !== undefined && classify(text)._tag === "plain") plaintext.push(stored);
              }
              if (plaintext.length === 0) {
                sealedProfiles.add(profile);
                return;
              }
              const profileKey = yield* freshKey(profile);
              const wrong = yield* wrongKey(profile, profileKey.kid);
              if (wrong !== undefined) {
                // Reads still work, each reporting what it can't open.
                yield* Effect.logWarning(`Left profile '${profile}' in plaintext: ${wrong}.`);
                return;
              }
              for (const stored of plaintext) {
                const text = yield* store.read(stored);
                if (text === undefined) continue;
                const sealedText = yield* store.read(sealedName(stored));
                if (sealedText !== undefined) {
                  // A crash between writing the sealed copy and removing the
                  // plaintext leaves both; the same text is not a conflict.
                  const opened = yield* open(sealedName(stored), sealedText);
                  if (opened._tag === "Found" && opened.text === text) {
                    yield* store.remove(stored);
                    continue;
                  }
                  // Never seal over a sealed sibling: the pair is a conflict for the user.
                  yield* Effect.logWarning(
                    `Left ${stored} in plaintext: ${sealedName(stored)} exists beside it.`,
                  );
                  continue;
                }
                yield* store.write(sealedName(stored), yield* seal(profileKey, text));
                yield* store.remove(stored);
              }
              sealedProfiles.add(profile);
            }).pipe(Effect.mapError(toVaultError(`Could not seal profile '${profile}'`))),
          );

    /** The profile a key or a profile directory belongs to. */
    const profileOf = (key_: string) => ownerOf(key_) ?? profileRootOf(key_);

    const vault: Vault = {
      list: (dir) =>
        Effect.gen(function* () {
          yield* validateVaultKey(dir);
          yield* ensureSealed(profileOf(dir));
          const entries = new Map<string, DocumentEntry>();
          for (const entry of yield* store.list(dir)) {
            const name =
              entry.kind === "file" && entry.name.endsWith(".sealed")
                ? `${entry.name.slice(0, -".sealed".length)}.json`
                : entry.name;
            entries.set(name, { name, kind: entry.kind });
          }
          return [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
        }).pipe(Effect.mapError(toVaultError(`Could not list ${dir}`))),
      read,
      write,
      remove: (key_, options) =>
        Effect.andThen(
          validateVaultKey(key_).pipe(Effect.andThen(ensureSealed(profileOf(key_)))),
          locked(
            Effect.gen(function* () {
              yield* validateVaultKey(key_);
              const stored = [
                ...(key_.endsWith(".json") ? storedForms(key_) : []),
                ...(options?.recursive ? yield* storedDocuments(store, [key_]) : []),
              ];
              const unreadable = yield* unreadableAt(stored);
              if (unreadable.length > 0) {
                return yield* new VaultError({
                  message: `Refusing to remove ${unreadable.join(", ")}. Remove it yourself if you mean to.`,
                });
              }
              let removed = false;
              for (const form of storedForms(key_)) {
                removed = (yield* store.remove(form, options)) || removed;
              }
              const profile = profileRootOf(key_);
              if (profile !== undefined) yield* forgetKeyIfUnused(profile);
              return removed;
            }),
          ),
        ).pipe(Effect.mapError(toVaultError(`Could not remove ${key_}`))),
      rename: (from, to) =>
        Effect.andThen(
          validateVaultKey(from).pipe(Effect.andThen(ensureSealed(profileOf(from)))),
          locked(
            Effect.gen(function* () {
              yield* validateVaultKey(from);
              yield* validateVaultKey(to);
              const fromProfile = ownerOf(from) ?? profileRootOf(from);
              const toProfile = ownerOf(to) ?? profileRootOf(to);
              if (fromProfile !== toProfile) {
                // Only a profile's whole directory moves to another profile:
                // its documents stay sealed with the key that comes with them.
                const fromRoot = profileRootOf(from);
                const toRoot = profileRootOf(to);
                if (fromRoot === undefined || toRoot === undefined) {
                  return yield* new VaultError({
                    message: `Can't move ${from} to ${to}: a document can only move within its profile.`,
                  });
                }
                yield* carryKey(fromRoot, toRoot);
                yield* store.rename(from, to);
                yield* forgetKeyIfUnused(fromRoot);
                return;
              }
              // A document moves in the form it is stored in; a directory as is.
              for (const form of storedForms(from)) {
                if (form !== from && (yield* store.read(form)) === undefined) continue;
                if (
                  form === from &&
                  from.endsWith(".json") &&
                  (yield* store.read(form)) === undefined
                ) {
                  continue;
                }
                return yield* store.rename(form, form === from ? to : sealedName(to));
              }
            }),
          ),
        ).pipe(Effect.mapError(toVaultError(`Could not move ${from}`))),
      makeDirectory: (dir) =>
        validateVaultKey(dir).pipe(
          Effect.andThen(store.makeDirectory(dir)),
          Effect.mapError(toVaultError(`Could not create ${dir}`)),
        ),
    };
    return { vault, key, sealedDocumentExists };
  });

/** A vault whose every call fails: a configured backend that isn't installed. */
const unavailableVault = (message: string): Vault => {
  const fail = Effect.fail(new VaultError({ message }));
  return {
    list: () => fail,
    read: () => fail,
    write: () => fail,
    remove: () => fail,
    rename: () => fail,
    makeDirectory: () => fail,
  };
};

/**
 * The coordinator's store and key, from `~/.alchemy/config.json`. A backend
 * or key source that is configured but not installed makes every call fail:
 * profiles are never read from, or written to, anywhere else instead.
 */
export const openCoordinatorVault = Effect.gen(function* () {
  const config = yield* readConfig;
  const { backend, ...storeOptions } = config.store;
  let store: DocumentStore;
  if (backend === "file") {
    store = yield* fileStore(yield* rootDir);
  } else {
    const contributed = (yield* profileBackends).get(backend);
    if (contributed === undefined) {
      return {
        vault: unavailableVault(
          `Profiles are stored in '${backend}', which is not installed. ` +
            "Install its plugin with `alchemy plugin add <package>`; nothing was read or written.",
        ),
      };
    }
    const open = yield* contributed.load;
    store = yield* open(storeOptions).pipe(Effect.provide(coordinatorServices));
  }
  const fs = yield* FileSystem.FileSystem;
  const withConfig = <A>(
    use: (
      spec: KeySpec,
      config: ProfilesConfig,
    ) => Effect.Effect<A, KeySourceError, FileSystem.FileSystem>,
    profile: string,
  ) =>
    // The config is read on every call, so a `key move` in another process
    // is seen at once.
    readConfig.pipe(
      Effect.mapError((cause) =>
        cause instanceof KeySourceError
          ? cause
          : new KeySourceError({ message: `Could not read the config: ${cause.message}`, cause }),
      ),
      Effect.flatMap((current) => use(keySpecFor(current, profile), current)),
      Effect.provideService(FileSystem.FileSystem, fs),
    );
  const sourceOf = (spec: KeySpec, profile: string) => {
    const { source, ...options } = spec;
    return Effect.map(openKeySource(source), (impl) => ({
      impl,
      options: { ...options, profile },
    }));
  };
  const sealed = yield* sealedVault(store, (profile) => ({
    name: keySpecFor(config, profile).source,
    read: withConfig(
      (spec) => Effect.flatMap(sourceOf(spec, profile), ({ impl, options }) => impl.read(options)),
      profile,
    ),
    write: (bytes) =>
      withConfig(
        (spec) =>
          Effect.flatMap(sourceOf(spec, profile), ({ impl, options }) =>
            impl.writable
              ? impl.write(bytes, options)
              : Effect.fail(
                  new KeySourceError({ message: `The key source '${spec.source}' is read-only.` }),
                ),
          ),
        profile,
      ),
    inherit: (from) =>
      withConfig(
        (_, current) =>
          current.keys[from] === undefined || current.keys[profile] !== undefined
            ? Effect.void
            : writeConfig({ keys: { ...current.keys, [profile]: current.keys[from] } }).pipe(
                Effect.mapError((cause) =>
                  cause instanceof KeySourceError
                    ? cause
                    : new KeySourceError({ message: cause.message, cause }),
                ),
              ),
        profile,
      ),
    remove: withConfig(
      (spec, current) =>
        Effect.gen(function* () {
          const { impl, options } = yield* sourceOf(spec, profile);
          yield* impl.remove(options);
          if (current.keys[profile] !== undefined) {
            const { [profile]: _, ...keys } = current.keys;
            yield* writeConfig({ keys }).pipe(
              Effect.mapError((cause) =>
                cause instanceof KeySourceError
                  ? cause
                  : new KeySourceError({ message: cause.message, cause }),
              ),
            );
          }
        }),
      profile,
    ),
  }));
  return sealed;
}).pipe(Effect.mapError(toVaultError("Could not open the profile store")));

const vaults = new Map<string, Effect.Effect<Vault, never, VaultServices>>();

/**
 * This process's vault for the current `ALCHEMY_HOME`, opened on first use
 * and shared by the profile and credentials stores.
 */
export const getVault: Effect.Effect<Vault, never, VaultServices> = Effect.gen(function* () {
  const home = yield* rootDir;
  let cached = vaults.get(home);
  if (cached === undefined) {
    cached = yield* makeVault(home).pipe(Effect.cached);
    vaults.set(home, cached);
  }
  return yield* cached;
});

/** Forget every opened vault, so the next call opens them again. For tests. */
export const resetVaults = () => vaults.clear();

const makeVault = (home: string): Effect.Effect<Vault, never, VaultServices> =>
  Effect.gen(function* () {
    if (profileRole(home) === "coordinator") return yield* coordinatorVault;
    const ci = yield* Config.Boolean("CI").pipe(
      Config.withDefault(false),
      Effect.orElseSucceed(() => false),
    );
    if (ci) return plainVault(memoryStore());
    const { remoteVault } = yield* Effect.promise(() => import("./Coordinator.ts"));
    return remoteVault(home);
  });

/**
 * The coordinator's own vault. Opening it can fail (a broken config file),
 * so it is retried on each call until it opens. Each profile's plaintext
 * documents are sealed the first time the profile is used.
 */
const coordinatorVault: Effect.Effect<Vault, never, VaultServices> = Effect.gen(function* () {
  const services = yield* Effect.context<VaultServices>();
  let opened: Vault | undefined;
  const open = Effect.suspend(() =>
    opened !== undefined
      ? Effect.succeed(opened)
      : openCoordinatorVault.pipe(
          Effect.map(({ vault }) => vault),
          Effect.tap((vault) => Effect.sync(() => (opened = vault))),
          Effect.provideContext(services),
        ),
  );
  return {
    list: (dir) => Effect.flatMap(open, (vault) => vault.list(dir)),
    read: (key) => Effect.flatMap(open, (vault) => vault.read(key)),
    write: (key, text) => Effect.flatMap(open, (vault) => vault.write(key, text)),
    remove: (key, options) => Effect.flatMap(open, (vault) => vault.remove(key, options)),
    rename: (from, to) => Effect.flatMap(open, (vault) => vault.rename(from, to)),
    makeDirectory: (dir) => Effect.flatMap(open, (vault) => vault.makeDirectory(dir)),
  } satisfies Vault;
});

export { SealError };
