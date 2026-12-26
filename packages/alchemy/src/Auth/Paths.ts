import os from "node:os";
import * as Effect from "effect/Effect";
import path from "pathe";
import { optionalEnv } from "../Util/Env.ts";

/**
 * Root of alchemy's user-level auth state (`~/.alchemy`). Overridable with
 * `ALCHEMY_HOME`, which relocates profiles, credential files,
 * and cross-process locks together — used by tests to isolate a temp home
 * and available to users who keep dotfiles elsewhere. Read through `Config`
 * each time it runs, so an override set after module load (e.g. in a test)
 * still takes effect. An empty `ALCHEMY_HOME` counts as unset, never as the
 * current directory.
 */
export const rootDir: Effect.Effect<string> = Effect.gen(function* () {
  const home = yield* optionalEnv("ALCHEMY_HOME");
  if (home !== undefined) return path.resolve(home);
  return path.join(yield* Effect.sync(() => os.homedir()), ".alchemy");
});

/** A profile's name: also a directory, a key file and a keyring account. */
export const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const configFilePath = (root: string) => path.join(root, "profiles.json");

/** Directory containing one directory per named profile. */
export const profilesDirPath = (root: string) => path.join(root, "profiles");

/** Directory containing all provider documents for a named profile. */
export const profileDirPath = (root: string, profile: string) =>
  path.join(profilesDirPath(root), profile);

/** Cached state-store credentials for a profile, beside its provider documents. */
export const profileStateStoresDirPath = (root: string, profile: string) =>
  path.join(profileDirPath(root, profile), "state-stores");

/** The single persisted document for one provider in one profile. */
export const profileProviderFilePath = (root: string, profile: string, provider: string) =>
  path.join(profileDirPath(root, profile), `${provider.toLowerCase()}.json`);

export const credentialsDirPath = (root: string) => path.join(root, "credentials");

export const profileCredentialsDirPath = (root: string, profile: string) =>
  path.join(credentialsDirPath(root), profile);

/**
 * The global install: an npm project holding alchemy, its peers and the
 * providers and plugins installed for use outside any project. `bin/cli.js`
 * sets it up and runs from it when no project-local alchemy is found.
 */
export const globalDirPath = (root: string) => path.join(root, "global");
