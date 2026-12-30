import { randomBytes } from "node:crypto";
import * as kms from "@distilled.cloud/gcp/cloudkms_v1";
import type { Credentials } from "@distilled.cloud/gcp/Credentials";
import * as Provisioning from "alchemy/State/Provisioning";
import { StateAccess, StateStoreError } from "alchemy/State/State";
import type { SealingScope, StateEncryptionService } from "alchemy/State/StateEncryption";
import { crc32c } from "alchemy/Util/crc32c";
import { reveal } from "alchemy/Util/Redaction";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { GcpEnvironment } from "../Environment.ts";
import { int64Input, int64Strings } from "../internal/Int64.ts";

/** The Cloud KMS key a `GCP.stateEncryption()` layer encrypts with. */
export class StateKmsKey extends Context.Service<
  StateKmsKey,
  {
    /** The key's resource name, resolved (and for the store's own key, created) once. */
    readonly name: Effect.Effect<string, StateStoreError>;
    /**
     * Name the GCP store this key serves. A layer given neither `kmsKeyName`
     * nor `name` then uses that store's own key, `alchemy-state-<name>`,
     * instead of the project's default. Call it before {@link name}.
     */
    readonly forStore: (name: string | undefined) => Effect.Effect<void>;
  }
>()("GCP/StateKmsKey") {}

/** Context required by the distilled Cloud KMS operations. */
export type KmsDeps = Credentials | HttpClient | GcpEnvironment;

/** Names Cloud KMS in the records it seals. */
export const KMS_STATE_ENCRYPTION_ID = "gcp-kms";

/** The key ring every state store's own key lives in. Cloud KMS never deletes a key ring. */
export const STATE_KEY_RING_ID = "alchemy-state";

/** Yearly rotation, like the AWS state store's key. */
const ROTATION_PERIOD_SECONDS = 31_536_000;

const DATA_KEY_BYTES = 32;

/** The CryptoKey id of a state store's own key. */
export const createStateKeyId = (name?: string) =>
  `alchemy-state${name === undefined ? "" : `-${name}`}`;

const stateKeyRingName = (project: string, location: string) =>
  `projects/${project}/locations/${location}/keyRings/${STATE_KEY_RING_ID}`;

/** The resource name of a state store's own key. */
export const createStateKeyName = (project: string, location: string, name?: string) =>
  `${stateKeyRingName(project, location)}/cryptoKeys/${createStateKeyId(name)}`;

const getCryptoKey = (name: string) =>
  kms
    .getProjectsLocationsKeyRingsCryptoKeys({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const getKeyRing = (name: string) =>
  kms
    .getProjectsLocationsKeyRings({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** Whether a key can wrap data keys now. */
const isUsable = (key: kms.CryptoKey | undefined): key is kms.CryptoKey =>
  key?.purpose === "ENCRYPT_DECRYPT" && key.primary?.state === "ENABLED";

/** The key's resource name, or why it can't wrap data keys. */
const usableKeyName = (name: string, key: kms.CryptoKey | undefined) => {
  if (key === undefined) {
    return Effect.fail(
      new StateStoreError({ message: `The state store's Cloud KMS key '${name}' was not found` }),
    );
  }
  if (key.purpose !== "ENCRYPT_DECRYPT") {
    return Effect.fail(
      new StateStoreError({
        message: `The state store's Cloud KMS key '${name}' has purpose '${key.purpose ?? "unknown"}'; expected 'ENCRYPT_DECRYPT'.`,
      }),
    );
  }
  if (key.primary?.state !== "ENABLED") {
    return Effect.fail(
      new StateStoreError({
        message: `The state store's Cloud KMS key '${name}' has a primary version that is ${key.primary?.state ?? "missing"}; enable it, or provide GCP.stateEncryption() with another key.`,
      }),
    );
  }
  return Effect.succeed(key.name ?? name);
};

/** Turn on yearly rotation of the key. */
const enableRotation = Effect.fn("GCP.state.enableKeyRotation")(function* (name: string) {
  const next = DateTime.formatIso(
    DateTime.makeUnsafe((yield* Clock.currentTimeMillis) + ROTATION_PERIOD_SECONDS * 1000),
  );
  yield* kms.patchProjectsLocationsKeyRingsCryptoKeys({
    name,
    updateMask: "rotationPeriod,nextRotationTime",
    rotationPeriod: `${ROTATION_PERIOD_SECONDS}s`,
    nextRotationTime: next,
  });
});

/**
 * Bring back a key version scheduled for destruction, and enable it: a
 * restored version comes back disabled.
 */
const restoreVersion = Effect.fn("GCP.state.restoreKeyVersion")(function* (version: string) {
  yield* kms.restoreProjectsLocationsKeyRingsCryptoKeysCryptoKeyVersions({
    name: version,
    body: {},
  });
  yield* kms.patchProjectsLocationsKeyRingsCryptoKeysCryptoKeyVersions({
    name: version,
    updateMask: "state",
    state: "ENABLED",
  });
});

/**
 * Observe-then-ensure a state store's own key: create its key ring and the
 * key if missing (tolerating create races), bring its primary version back
 * if it is scheduled for destruction, and turn on rotation. Returns the
 * key's resource name.
 */
export const ensureStateKey = Effect.fn("GCP.state.ensureKey")(function* (
  project: string,
  location: string,
  name?: string,
) {
  const ringName = stateKeyRingName(project, location);
  if ((yield* getKeyRing(ringName)) === undefined) {
    yield* Effect.logInfo(`GCP state store: creating Cloud KMS key ring ${ringName}`);
    yield* (
      kms
        .createProjectsLocationsKeyRings({
          parent: `projects/${project}/locations/${location}`,
          keyRingId: STATE_KEY_RING_ID,
        })
        // Another first caller created it.
        .pipe(Effect.catchTag("Conflict", () => Effect.void))
    );
  }

  const keyName = createStateKeyName(project, location, name);
  let key = yield* getCryptoKey(keyName);
  if (key === undefined) {
    yield* Effect.logInfo(`GCP state store: creating Cloud KMS key ${keyName}`);
    key = yield* (
      kms
        .createProjectsLocationsKeyRingsCryptoKeys({
          parent: ringName,
          cryptoKeyId: createStateKeyId(name),
          purpose: "ENCRYPT_DECRYPT",
          versionTemplate: {
            algorithm: "GOOGLE_SYMMETRIC_ENCRYPTION",
            protectionLevel: "SOFTWARE",
          },
        })
        // Another first caller created it; use its key.
        .pipe(Effect.catchTag("Conflict", () => getCryptoKey(keyName)))
    );
  }
  if (key?.primary?.state === "PENDING_GENERATION") {
    key = yield* getCryptoKey(keyName).pipe(
      Effect.repeat({
        until: (found) => found?.primary?.state !== "PENDING_GENERATION",
        schedule: Schedule.spaced("500 millis"),
        times: 10,
      }),
    );
  }
  const primary = key?.primary;
  if (primary?.state === "DESTROY_SCHEDULED" && primary.name !== undefined) {
    // Destroying the version would make every secret sealed under it unreadable.
    yield* Effect.logWarning(
      `GCP state store: the primary version of Cloud KMS key ${keyName} was scheduled for destruction; restoring it, since the state's secrets are sealed under it.`,
    );
    yield* restoreVersion(primary.name);
    key = yield* getCryptoKey(keyName);
  }
  const usable = yield* usableKeyName(keyName, key);
  if (key?.rotationPeriod === undefined) yield* enableRotation(usable);
  return usable;
});

/**
 * The resource name of the key a store's data keys are wrapped with:
 * `kmsKeyName` when given, otherwise the store's own key
 * ({@link createStateKeyName}), created on first use (in CI, only with
 * `--yes`, like the store's other resources).
 */
export const resolveStateKey = Effect.fn("GCP.state.resolveKey")(function* (options: {
  readonly kmsKeyName?: string;
  readonly location?: string;
  readonly name?: string;
  readonly store: Provisioning.StoreRef;
}) {
  if (options.kmsKeyName !== undefined) {
    return yield* usableKeyName(options.kmsKeyName, yield* getCryptoKey(options.kmsKeyName));
  }
  if (options.name !== undefined) yield* Provisioning.storeName(options.name);
  const { project, region } = yield* GcpEnvironment.current;
  const location = (options.location ?? region).toLowerCase();
  const keyName = createStateKeyName(project, location, options.name);
  const label = `State store Cloud KMS key '${keyName}'`;
  const existing = yield* getCryptoKey(keyName);
  if (!isUsable(existing)) {
    return yield* Provisioning.deployMissing(
      { ...options.store, label, incomplete: existing !== undefined },
      ensureStateKey(project, location, options.name),
    );
  }
  // A read-only run leaves an existing key's settings alone.
  if (existing.rotationPeriod === undefined && (yield* StateAccess) !== "read-only") {
    yield* Provisioning.convergeSettings(
      { ...options.store, label, problem: "has automatic rotation turned off" },
      enableRotation(keyName),
    );
  }
  return existing.name ?? keyName;
});

/**
 * The additional authenticated data that binds each wrapped data key to its
 * stack and stage: a key wrapped for one stage does not unwrap for another.
 */
export const scopeAad = (scope: SealingScope) =>
  Buffer.from(`alchemy:${scope.stack}\u0000${scope.stage}`, "utf8");

/**
 * A wrapped data key: the ciphertext, and the key that wrapped it. Cloud KMS
 * decrypts by key name, so records sealed under an earlier key stay readable
 * only if they carry it.
 */
const WrappedKey = Schema.fromJsonString(
  Schema.Struct({ key: Schema.NonEmptyString, ciphertext: Schema.NonEmptyString }),
);
const decodeWrapped = Schema.decodeUnknownOption(WrappedKey);

/** A wrapped data key (its Cloud KMS key and ciphertext) as opaque base64. */
export const encodeWrappedKey = (key: string, ciphertext: string) =>
  Buffer.from(JSON.stringify({ key, ciphertext }), "utf8").toString("base64");

/** The wrapped data key {@link encodeWrappedKey} wrote, or `undefined` for anything else. */
export const decodeWrappedKey = (wrapped: string) =>
  Option.getOrUndefined(decodeWrapped(Buffer.from(wrapped, "base64").toString("utf8")));

/** A CRC32C as Cloud KMS sends it: an int64, which JSON carries as a string. */
const checksum = (bytes: Uint8Array) => String(crc32c(bytes));

const corrupted = (what: string) =>
  new StateStoreError({
    message: `Cloud KMS ${what} was corrupted in transit (its CRC32C checksum does not match); run the deploy again.`,
  });

/**
 * State encryption over Cloud KMS. Cloud KMS has no `GenerateDataKey`, so a
 * 256-bit data key is generated here and wrapped with `encrypt` under
 * `keyName`, bound to its stage by the additional authenticated data, and
 * unwrapped with `decrypt`. Every payload is checked against its CRC32C in
 * both directions.
 */
export const kmsKeyring = (
  keyName: Effect.Effect<string, StateStoreError>,
  run: <A, E extends { readonly message?: string; readonly _tag?: string }>(
    effect: Effect.Effect<A, E, KmsDeps>,
  ) => Effect.Effect<A, StateStoreError>,
): StateEncryptionService => ({
  id: KMS_STATE_ENCRYPTION_ID,
  generate: (scope) =>
    Effect.gen(function* () {
      const name = yield* keyName;
      // The data key seals state with local AES, which needs its raw bytes.
      const plaintext = yield* Effect.sync(() => randomBytes(DATA_KEY_BYTES));
      const aad = scopeAad(scope);
      const encrypted = yield* run(
        kms.encryptProjectsLocationsKeyRingsCryptoKeys({
          name,
          plaintext: Redacted.make(plaintext.toString("base64")),
          plaintextCrc32c: int64Input(checksum(plaintext)),
          additionalAuthenticatedData: aad.toString("base64"),
          additionalAuthenticatedDataCrc32c: int64Input(checksum(aad)),
        }),
      );
      const ciphertext = encrypted.ciphertext;
      if (ciphertext === undefined || ciphertext === "") {
        return yield* new StateStoreError({ message: "Cloud KMS returned no ciphertext" });
      }
      if (
        encrypted.verifiedPlaintextCrc32c !== true ||
        encrypted.verifiedAdditionalAuthenticatedDataCrc32c !== true
      ) {
        return yield* corrupted("did not verify the data key it was sent, which");
      }
      if (
        int64Strings(encrypted.ciphertextCrc32c) !== checksum(Buffer.from(ciphertext, "base64"))
      ) {
        return yield* corrupted("returned a wrapped data key that");
      }
      return {
        plaintext: new Uint8Array(plaintext),
        wrapped: encodeWrappedKey(name, ciphertext),
      };
    }).pipe(
      Effect.mapError(
        (error) =>
          new StateStoreError({
            message: `Could not create a data key to seal the secrets of '${scope.stack}/${scope.stage}': ${error.message}`,
          }),
      ),
    ),
  unwrap: (wrapped, scope) =>
    Effect.gen(function* () {
      const envelope = decodeWrappedKey(wrapped);
      if (envelope === undefined) {
        return yield* new StateStoreError({ message: "the wrapped data key is malformed" });
      }
      const aad = scopeAad(scope);
      const decrypted = yield* run(
        kms.decryptProjectsLocationsKeyRingsCryptoKeys({
          name: envelope.key,
          ciphertext: envelope.ciphertext,
          ciphertextCrc32c: int64Input(checksum(Buffer.from(envelope.ciphertext, "base64"))),
          additionalAuthenticatedData: aad.toString("base64"),
          additionalAuthenticatedDataCrc32c: int64Input(checksum(aad)),
        }),
      );
      if (decrypted.plaintext === undefined) {
        return yield* new StateStoreError({ message: "Cloud KMS returned no plaintext" });
      }
      const plaintext = new Uint8Array(Buffer.from(reveal(decrypted.plaintext), "base64"));
      if (int64Strings(decrypted.plaintextCrc32c) !== checksum(plaintext)) {
        return yield* corrupted("returned a data key that");
      }
      return plaintext;
    }).pipe(
      Effect.mapError(
        (error) =>
          new StateStoreError({
            message: `Could not open the sealed secrets of '${scope.stack}/${scope.stage}' with Cloud KMS: ${error.message}`,
          }),
      ),
    ),
});
