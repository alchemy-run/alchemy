import { expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import path from "pathe";
import { keyFilePath } from "@/Auth/KeySource.ts";
import { ProfileStore } from "@/Auth/Profile.ts";
import { generateKeyBytes, importKey, seal } from "@/Auth/Seal.ts";
import { fileStore, getVault, resetVaults, sealedVault } from "@/Auth/Vault.ts";
import { withTempHome } from "./tempHome.ts";

const options = { tags: ["unit", "local"], exclusive: true } as const;

const providerDocument = (provider: string, values: Record<string, unknown>) =>
  JSON.stringify({ format: "alchemy.profile/v1", provider, metadata: {}, values });

it.live(
  "seals documents and keeps the key beside them, readable only by you",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Cloudflare", {
          method: "token",
          token: "s3cret",
        });

        const raw = yield* fs.readFileString(path.join(home, "profiles/work/cloudflare.sealed"));
        expect(raw).not.toContain("s3cret");
        expect(JSON.parse(raw).format).toBe("alchemy.sealed/v1");
        const key = yield* fs.stat(keyFilePath(home, "work"));
        expect(key.mode & 0o777).toBe(0o600);
        expect((yield* profiles.getProfile("work"))?.providers.Cloudflare).toEqual({
          method: "token",
          token: "s3cret",
        });
      }),
    ),
  options,
);

it.live(
  "seals plaintext profiles written before sealing existed",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const file = path.join(home, "profiles/old/cloudflare.json");
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(
          file,
          providerDocument("Cloudflare", { method: "token", token: "t" }),
        );

        const profiles = yield* ProfileStore;
        expect((yield* profiles.getProfile("old"))?.providers.Cloudflare).toEqual({
          method: "token",
          token: "t",
        });
        // Sealed under another name, so older copies of alchemy never see it.
        expect(yield* fs.exists(file)).toBe(false);
        const sealed = path.join(home, "profiles/old/cloudflare.sealed");
        expect(JSON.parse(yield* fs.readFileString(sealed)).format).toBe("alchemy.sealed/v1");
      }),
    ),
  options,
);

it.live(
  "leaves a profile sealed with another key alone",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });

        const foreignKey = yield* importKey(yield* generateKeyBytes);
        const foreign = yield* seal(foreignKey, providerDocument("Cloudflare", { method: "x" }));
        const file = path.join(home, "profiles/work/cloudflare.json");
        yield* fs.writeFileString(file, foreign);

        // Listed without it, never backed up or rewritten.
        expect((yield* profiles.getProfile("work"))?.providers).toEqual({
          Neon: { method: "token" },
        });
        expect(yield* fs.readDirectory(path.dirname(file))).toEqual(
          expect.arrayContaining(["cloudflare.json", "neon.sealed"]),
        );
        expect(
          (yield* fs.readDirectory(path.dirname(file))).some((f) => f.includes(".invalid-")),
        ).toBe(false);
        const error = yield* profiles
          .setProviderConfig("work", "Cloudflare", { method: "y" })
          .pipe(Effect.flip);
        expect(error.message).toContain("sealed with another key");
        expect(yield* fs.readFileString(file)).toBe(foreign);
      }),
    ),
  options,
);

it.live(
  "leaves a document in a newer format alone",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        const file = path.join(home, "profiles/work/cloudflare.json");
        const future = JSON.stringify({ format: "alchemy.sealed/v9", whatever: true });
        yield* fs.writeFileString(file, future);

        expect((yield* profiles.getProfile("work"))?.providers).toEqual({});
        const vault = yield* getVault;
        const document = yield* vault.read("profiles/work/cloudflare.json");
        expect(document._tag).toBe("Unreadable");
        expect(yield* fs.readFileString(file)).toBe(future);
      }),
    ),
  options,
);

it.live(
  "never replaces a lost key while sealed documents exist",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        yield* fs.remove(keyFilePath(home, "work"));

        const store = yield* fileStore(home);
        let generated = false;
        const { vault } = yield* sealedVault(store, () => ({
          name: "file",
          read: Effect.succeed(undefined),
          write: () => Effect.sync(() => void (generated = true)),
        }));
        const error = yield* vault.read("profiles/work/neon.json").pipe(Effect.flip);
        expect(error.message).toContain(
          "holds no key for profile 'work', but its sealed documents exist",
        );
        expect(generated).toBe(false);
      }),
    ),
  options,
);

it.live(
  "fails rather than generating a key when the key source errors",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const store = yield* fileStore(home);
        const { KeySourceError } = yield* Effect.promise(() => import("@/Auth/KeySource.ts"));
        let generated = false;
        const { vault } = yield* sealedVault(store, () => ({
          name: "keyring",
          read: Effect.fail(new KeySourceError({ message: "the keyring is locked" })),
          write: () => Effect.sync(() => void (generated = true)),
        }));
        const error = yield* vault.write("profiles/work/neon.json", "{}").pipe(Effect.flip);
        expect(error.message).toContain("the keyring is locked");
        expect(generated).toBe(false);
      }),
    ),
  options,
);

it.live(
  "reads and writes nothing when the configured backend is not installed",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          path.join(home, "config.json"),
          JSON.stringify({ profiles: { store: { backend: "team-vault" } } }),
        );
        const profiles = yield* ProfileStore;
        const error = yield* profiles.readManifest.pipe(Effect.flip);
        expect(error.message).toContain("'team-vault', which is not installed");
        expect(yield* fs.exists(path.join(home, "profiles"))).toBe(false);
        expect(yield* fs.exists(path.join(home, "keys"))).toBe(false);
      }),
    ),
  options,
);

it.live(
  "two vaults opening at once agree on one key",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const { BUILTIN_KEY_SOURCES } = yield* Effect.promise(() => import("@/Auth/KeySource.ts"));
        const file = BUILTIN_KEY_SOURCES.file!.impl;
        const source = ((profile: string) => ({
          name: "file",
          read: file.read({ profile }),
          write: (key: Uint8Array) => file.write!(key, { profile }),
        })) as never;
        const open = Effect.flatMap(fileStore(home), (store) => sealedVault(store, source));
        const [a, b] = yield* Effect.all([open, open]);
        yield* Effect.all(
          [a.vault.write("profiles/one/a.json", "{}"), b.vault.write("profiles/two/b.json", "{}")],
          { concurrency: 2 },
        );
        const reopened = yield* Effect.flatMap(fileStore(home), (store) =>
          sealedVault(store, source),
        );
        expect((yield* reopened.vault.read("profiles/one/a.json"))._tag).toBe("Found");
        expect((yield* reopened.vault.read("profiles/two/b.json"))._tag).toBe("Found");
      }),
    ),
  options,
);

it.live(
  "seals with the key the source holds now, not one cached before the profile was recreated",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const { BUILTIN_KEY_SOURCES } = yield* Effect.promise(() => import("@/Auth/KeySource.ts"));
        const file = BUILTIN_KEY_SOURCES.file!.impl;
        const source = ((profile: string) => ({
          name: "file",
          read: file.read({ profile }),
          write: (key: Uint8Array) => file.write!(key, { profile }),
          remove: file.remove!({ profile }),
        })) as never;
        const open = Effect.flatMap(fileStore(home), (store) => sealedVault(store, source));
        const [a, b] = yield* Effect.all([open, open]);
        yield* a.vault.write("profiles/work/a.json", "{}");
        expect((yield* a.vault.read("profiles/work/a.json"))._tag).toBe("Found");
        // Another process deletes the profile, which forgets its key.
        yield* b.vault.remove("profiles/work", { recursive: true });
        yield* a.vault.write("profiles/work/b.json", '{"after":true}');

        const reopened = yield* open;
        const read = yield* reopened.vault.read("profiles/work/b.json");
        expect(read).toEqual({ _tag: "Found", text: '{"after":true}' });
      }),
    ),
  options,
);

it.live(
  "refuses to write with a key none of the profile's documents are sealed with",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        // The source now hands out another key, as a misconfigured one would.
        yield* fs.writeFileString(
          keyFilePath(home, "work"),
          Buffer.from(yield* generateKeyBytes).toString("hex"),
        );
        resetVaults();

        const refused = yield* profiles
          .setProviderConfig("work", "Cloudflare", { method: "token" })
          .pipe(Effect.flip);
        expect(refused.message).toContain("and the key its source holds is");
        expect(yield* fs.exists(path.join(home, "profiles/work/cloudflare.sealed"))).toBe(false);
      }),
    ),
  options,
);

it.live(
  "refuses to rename a profile whose documents are sealed with more than one key",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        for (const name of ["work", "other"]) {
          yield* profiles.createProfile(name);
          yield* profiles.setProviderConfig(name, "Neon", { method: "token" });
        }
        // A document sealed with another profile's key, copied in by hand.
        yield* fs.copyFile(
          path.join(home, "profiles/other/neon.sealed"),
          path.join(home, "profiles/work/axiom.sealed"),
        );
        resetVaults();

        const refused = yield* profiles.renameProfile("work", "job").pipe(Effect.flip);
        expect(refused.message).toContain("Nothing was moved");
        expect(yield* fs.exists(path.join(home, "profiles/work/axiom.sealed"))).toBe(true);
        expect(yield* fs.exists(keyFilePath(home, "work"))).toBe(true);
        expect(yield* fs.exists(path.join(home, "profiles/job"))).toBe(false);
      }),
    ),
  options,
);

it.live(
  "finishes sealing a document a crash left in both forms",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        const sealedFile = path.join(home, "profiles/work/neon.sealed");
        const vault = yield* getVault;
        const found = yield* vault.read("profiles/work/neon.json");
        if (found._tag !== "Found") throw new Error(found._tag);
        // The crash: the sealed copy was written, the plaintext not yet removed.
        yield* fs.writeFileString(path.join(home, "profiles/work/neon.json"), found.text);
        resetVaults();

        expect((yield* profiles.getProfile("work"))?.providers.Neon).toEqual({ method: "token" });
        expect(yield* fs.exists(path.join(home, "profiles/work/neon.json"))).toBe(false);
        expect(yield* fs.exists(sealedFile)).toBe(true);
      }),
    ),
  options,
);

it.live(
  "refuses to delete a profile holding documents it can't read",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        const file = path.join(home, "profiles/work/cloudflare.json");
        const future = JSON.stringify({ format: "alchemy.sealed/v9" });
        yield* fs.writeFileString(file, future);

        expect(
          (yield* profiles.deleteProviderConfig("work", "Cloudflare").pipe(Effect.flip)).message,
        ).toContain("Refusing to remove");
        expect((yield* profiles.deleteProfile("work").pipe(Effect.flip)).message).toContain(
          "Refusing to remove",
        );
        expect(yield* fs.readFileString(file)).toBe(future);
      }),
    ),
  options,
);

it.live(
  "leaves a provider document in a newer profile format alone",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        const vault = yield* getVault;
        const document = JSON.stringify({ format: "alchemy.profile/v2", provider: "Cloudflare" });
        yield* vault.write("profiles/work/cloudflare.json", document);

        expect((yield* profiles.getProfile("work"))?.providers).toEqual({});
        const entries = yield* fs.readDirectory(path.join(home, "profiles/work"));
        expect(entries.some((entry) => entry.includes(".invalid-"))).toBe(false);
        const error = yield* profiles
          .setProviderConfig("work", "Cloudflare", { method: "x" })
          .pipe(Effect.flip);
        expect(error.message).toContain("newer format");
        const after = yield* vault.read("profiles/work/cloudflare.json");
        expect(after).toEqual({ _tag: "Found", text: document });
      }),
    ),
  options,
);

it.live(
  "a key source that errors fails the call instead of serving plaintext",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const file = path.join(home, "profiles/old/cloudflare.json");
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, providerDocument("Cloudflare", { method: "token" }));
        yield* fs.writeFileString(
          path.join(home, "config.json"),
          JSON.stringify({ profiles: { key: { source: "command", command: "exit 3" } } }),
        );
        const profiles = yield* ProfileStore;
        const error = yield* profiles.getProfile("old").pipe(Effect.flip);
        expect(error.message).toContain("exited with 3");
        expect(JSON.parse(yield* fs.readFileString(file)).format).toBe("alchemy.profile/v1");
      }),
    ),
  options,
);

it.live(
  "a plaintext profile an older alchemy wrote beside a sealed one is a conflict left alone",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "old" });
        const sealed = yield* fs.readFileString(path.join(home, "profiles/work/neon.sealed"));
        // What an older copy writes on its next login: plaintext `.json`.
        const plain = path.join(home, "profiles/work/neon.json");
        const plainText = providerDocument("Neon", { method: "new" });
        yield* fs.writeFileString(plain, plainText);

        expect((yield* profiles.getProfile("work"))?.providers.Neon).toBeUndefined();
        const error = yield* profiles
          .setProviderConfig("work", "Neon", { method: "newer" })
          .pipe(Effect.flip);
        expect(error.message).toContain("remove the one you don't want");
        expect(
          (yield* profiles.deleteProviderConfig("work", "Neon").pipe(Effect.flip)).message,
        ).toContain("Refusing to remove");
        expect(yield* fs.readFileString(plain)).toBe(plainText);
        expect(yield* fs.readFileString(path.join(home, "profiles/work/neon.sealed"))).toBe(sealed);
      }),
    ),
  options,
);

it.live(
  "serves only profile documents, never the key",
  () =>
    withTempHome(() =>
      Effect.gen(function* () {
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        const vault = yield* getVault;
        expect((yield* vault.read("key").pipe(Effect.flip)).message).toContain(
          "not a profile document",
        );
        expect((yield* vault.write("config.json", "{}").pipe(Effect.flip)).message).toContain(
          "not a profile document",
        );
      }),
    ),
  options,
);

it.live(
  "never seals plaintext over a document sealed with another key",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        // A key exists, then a new process opens the vault with both files there.
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Other", { method: "z" });
        resetVaults();
        const dir = path.join(home, "profiles/work");
        const foreign = yield* seal(
          yield* importKey(yield* generateKeyBytes),
          providerDocument("Neon", { method: "x" }),
        );
        yield* fs.writeFileString(path.join(dir, "neon.sealed"), foreign);
        yield* fs.writeFileString(
          path.join(dir, "neon.json"),
          providerDocument("Neon", { method: "y" }),
        );

        yield* profiles.getProfile("work");
        expect(yield* fs.readFileString(path.join(dir, "neon.sealed"))).toBe(foreign);
        expect(yield* fs.exists(path.join(dir, "neon.json"))).toBe(true);
      }),
    ),
  options,
);

it.live(
  "refuses to delete a provider document in a newer profile format",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        const vault = yield* getVault;
        const document = JSON.stringify({ format: "alchemy.profile/v2", provider: "Cloudflare" });
        yield* vault.write("profiles/work/cloudflare.json", document);

        expect(
          (yield* profiles.deleteProviderConfig("work", "Cloudflare").pipe(Effect.flip)).message,
        ).toContain("newer format");
        expect((yield* profiles.deleteProfile("work").pipe(Effect.flip)).message).toContain(
          "newer format",
        );
        expect(yield* vault.read("profiles/work/cloudflare.json")).toEqual({
          _tag: "Found",
          text: document,
        });
        void home;
      }),
    ),
  options,
);

it.live(
  "deletes nothing of a profile when any document in it can't be read",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        const credentials = path.join(home, "credentials/work/token.json");
        yield* fs.makeDirectory(path.dirname(credentials), { recursive: true });
        yield* fs.writeFileString(credentials, JSON.stringify({ token: "t" }));
        const nested = path.join(home, "profiles/work/state-stores/aws.json");
        yield* fs.makeDirectory(path.dirname(nested), { recursive: true });
        yield* fs.writeFileString(nested, JSON.stringify({ format: "alchemy.sealed/v9" }));

        expect((yield* profiles.deleteProfile("work").pipe(Effect.flip)).message).toContain(
          "Refusing to remove",
        );
        expect(yield* fs.exists(credentials)).toBe(true);
        expect(yield* fs.exists(nested)).toBe(true);
      }),
    ),
  options,
);

it.live(
  "deletes nothing when a nested document is in a newer profile format",
  () =>
    withTempHome(() =>
      Effect.gen(function* () {
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        const vault = yield* getVault;
        const document = JSON.stringify({ format: "alchemy.profile/v2" });
        yield* vault.write("profiles/work/nested/cloudflare.json", document);

        expect((yield* profiles.deleteProfile("work").pipe(Effect.flip)).message).toContain(
          "newer format",
        );
        expect(yield* vault.read("profiles/work/nested/cloudflare.json")).toEqual({
          _tag: "Found",
          text: document,
        });
      }),
    ),
  options,
);

it.live(
  "the v0 migration leaves credentials it can't read where they are",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        // An existing key: the unknown document alone would (rightly) stop
        // alchemy from creating one.
        yield* fs.makeDirectory(path.dirname(keyFilePath(home, "work")), { recursive: true });
        yield* fs.writeFileString(keyFilePath(home, "work"), "ab".repeat(32));
        yield* fs.writeFileString(
          path.join(home, "profiles.json"),
          JSON.stringify({ version: 0, profiles: { work: { Neon: { method: "stored" } } } }),
        );
        const future = path.join(home, "credentials/work/future.sealed");
        yield* fs.makeDirectory(path.dirname(future), { recursive: true });
        yield* fs.writeFileString(future, JSON.stringify({ format: "alchemy.sealed/v9" }));

        const profiles = yield* ProfileStore;
        yield* profiles.readManifest;
        expect(yield* fs.exists(future)).toBe(true);
        expect(yield* fs.exists(path.join(home, "profiles.json"))).toBe(false);
      }),
    ),
  options,
);

it.live(
  "the v0 migration backs up the original plaintext files",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          path.join(home, "profiles.json"),
          JSON.stringify({ version: 0, profiles: { legacy: { Neon: { method: "env" } } } }),
        );
        const sidecar = path.join(home, "credentials/legacy/neon-stored.json");
        yield* fs.makeDirectory(path.dirname(sidecar), { recursive: true });
        yield* fs.writeFileString(sidecar, JSON.stringify({ token: "t" }));

        const profiles = yield* ProfileStore;
        yield* profiles.readManifest;
        const backup = (yield* fs.readDirectory(home)).find((name) =>
          name.startsWith(".profiles-v0-"),
        );
        expect(backup).toBeDefined();
        expect(
          JSON.parse(
            yield* fs.readFileString(
              path.join(home, backup!, "credentials/legacy/neon-stored.json"),
            ),
          ),
        ).toEqual({ token: "t" });
      }),
    ),
  options,
);

it.live(
  "every profile is sealed with its own key",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        for (const name of ["work", "home"]) {
          yield* profiles.createProfile(name);
          yield* profiles.setProviderConfig(name, "Neon", { method: "token" });
        }
        const work = yield* fs.readFileString(keyFilePath(home, "work"));
        const other = yield* fs.readFileString(keyFilePath(home, "home"));
        expect(work).not.toBe(other);
        const kid = (file: string) =>
          Effect.map(fs.readFileString(path.join(home, file)), (text) => JSON.parse(text).kid);
        expect(yield* kid("profiles/work/neon.sealed")).not.toBe(
          yield* kid("profiles/home/neon.sealed"),
        );

        // Losing one profile's key leaves the others readable.
        yield* fs.remove(keyFilePath(home, "work"));
        resetVaults();
        expect((yield* profiles.getProfile("home"))?.providers.Neon).toEqual({ method: "token" });
        expect((yield* profiles.getProfile("work").pipe(Effect.flip)).message).toContain(
          "holds no key for profile 'work'",
        );
      }),
    ),
  options,
);

it.live(
  "renaming a profile takes its key along, and deleting one forgets it",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        const vault = yield* getVault;
        yield* vault.write("credentials/work/neon.json", JSON.stringify({ token: "t" }));
        const key = yield* fs.readFileString(keyFilePath(home, "work"));

        yield* profiles.renameProfile("work", "job");
        expect(yield* fs.readFileString(keyFilePath(home, "job"))).toBe(key);
        expect(yield* fs.exists(keyFilePath(home, "work"))).toBe(false);
        resetVaults();
        expect((yield* profiles.getProfile("job"))?.providers.Neon).toEqual({ method: "token" });
        expect(yield* (yield* getVault).read("credentials/job/neon.json")).toEqual({
          _tag: "Found",
          text: JSON.stringify({ token: "t" }),
        });

        yield* profiles.deleteProfile("job");
        expect(yield* fs.exists(keyFilePath(home, "job"))).toBe(false);
        expect(yield* fs.exists(path.join(home, "profiles/job"))).toBe(false);
      }),
    ),
  options,
);

it.live(
  "a key source can serve each profile from its own command",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const keys = path.join(home, "external");
        yield* fs.makeDirectory(keys);
        yield* fs.writeFileString(path.join(keys, "work"), "cd".repeat(32));
        yield* fs.writeFileString(
          path.join(home, "config.json"),
          JSON.stringify({
            profiles: { keys: { work: { source: "command", command: `cat ${keys}/{profile}` } } },
          }),
        );
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        yield* profiles.createProfile("home");
        yield* profiles.setProviderConfig("home", "Neon", { method: "token" });

        const kid = (file: string) =>
          Effect.map(fs.readFileString(path.join(home, file)), (text) => JSON.parse(text).kid);
        expect(yield* kid("profiles/work/neon.sealed")).toBe(
          (yield* importKey(Buffer.from("cd".repeat(32), "hex"))).kid,
        );
        // Profiles without their own entry use the default: a key file here.
        expect(yield* fs.exists(keyFilePath(home, "home"))).toBe(true);
        expect(yield* fs.exists(keyFilePath(home, "work"))).toBe(false);
      }),
    ),
  options,
);

it.live(
  "a sealed document altered on disk is refused, never read as garbage",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        const file = path.join(home, "profiles/work/neon.sealed");
        const envelope = JSON.parse(yield* fs.readFileString(file));
        // Same key id, one flipped bit in the ciphertext: only the tag can tell.
        const ct = Buffer.from(envelope.ct, "base64");
        ct[0] = ct[0]! ^ 1;
        const altered = JSON.stringify({ ...envelope, ct: ct.toString("base64") });
        yield* fs.writeFileString(file, altered);
        resetVaults();

        expect((yield* profiles.getProfile("work"))?.providers.Neon).toBeUndefined();
        expect((yield* (yield* getVault).read("profiles/work/neon.json"))._tag).toBe("Unreadable");
        yield* profiles.setProviderConfig("work", "Neon", { method: "other" }).pipe(Effect.flip);
        expect(yield* fs.readFileString(file)).toBe(altered);
      }),
    ),
  options,
);

it.live(
  "finishes sealing a profile an interrupted run left half sealed",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        const plain = path.join(home, "profiles/work/cloudflare.json");
        yield* fs.writeFileString(plain, providerDocument("Cloudflare", { method: "api-token" }));
        resetVaults();

        expect((yield* profiles.getProfile("work"))?.providers).toEqual({
          Neon: { method: "token" },
          Cloudflare: { method: "api-token" },
        });
        expect(yield* fs.exists(plain)).toBe(false);
        expect(yield* fs.exists(path.join(home, "profiles/work/cloudflare.sealed"))).toBe(true);
      }),
    ),
  options,
);

it.live(
  "won't rename a profile onto a name that already has a different key",
  () =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        yield* profiles.createProfile("work");
        yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
        // A key left behind for 'job', maybe the only copy of one.
        const stale = "ab".repeat(32);
        yield* fs.writeFileString(keyFilePath(home, "job"), `${stale}\n`);

        const error = yield* profiles.renameProfile("work", "job").pipe(Effect.flip);
        expect(error.message).toContain("already holds a different key for profile 'job'");
        expect((yield* fs.readFileString(keyFilePath(home, "job"))).trim()).toBe(stale);
        expect(yield* fs.exists(path.join(home, "profiles/job"))).toBe(false);
        resetVaults();
        expect((yield* profiles.getProfile("work"))?.providers.Neon).toEqual({ method: "token" });
      }),
    ),
  options,
);
