import { randomBytes } from "node:crypto";
import * as kms from "@distilled.cloud/gcp/cloudkms_v1";
import type { Credentials } from "@distilled.cloud/gcp/Credentials";
import * as Provisioning from "alchemy/State/Provisioning";
import { StateStoreError } from "alchemy/State/State";
import type { SealingScope, StateEncryptionService } from "alchemy/State/StateEncryption";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { GcpEnvironment } from "../Environment.ts";

/** Context required by the distilled Cloud KMS operations. */
export type KmsDeps = Credentials | HttpClient | GcpEnvironment;

/** Names Cloud KMS in the records it seals. */
export const KMS_STATE_ENCRYPTION_ID = "gcp-kms";

/** Default Cloud KMS key ring for Alchemy state encryption keys. */
export const DEFAULT_STATE_KEY_RING_ID = "alchemy-state";

/** Yearly rotation period in seconds, matching AWS KMS automatic rotation. */
const ROTATION_PERIOD_SECONDS = 31_536_000;

const DATA_KEY_BYTES = 32;

/** The CryptoKey id for a state store's own KMS key. */
export const createStateKeyId = (name?: string) =>
  `alchemy-state${name === undefined ? "" : `-${name}`}`;

/** Full Cloud KMS CryptoKey resource name for a state store's own key. */
export const createStateKeyName = (project: string, location: string, name?: string) =>
  `projects/${project}/locations/${location}/keyRings/${DEFAULT_STATE_KEY_RING_ID}/cryptoKeys/${createStateKeyId(name)}`;

const keyRingName = (project: string, location: string) =>
  `projects/${project}/locations/${location}/keyRings/${DEFAULT_STATE_KEY_RING_ID}`;

const getCryptoKey = (name: string) =>
  kms
    .getProjectsLocationsKeyRingsCryptoKeys({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const getKeyRing = (name: string) =>
  kms
    .getProjectsLocationsKeyRings({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const waitPrimaryEnabled = (name: string) =>
  getCryptoKey(name).pipe(
    Effect.repeat({
      until: (key) => key?.primary?.state !== "PENDING_GENERATION",
      schedule: Schedule.spaced("500 millis"),
      times: 10,
    }),
  );

const assertUsableKey = (name: string, key: kms.CryptoKey | undefined) => {
  if (key === undefined) {
    return Effect.fail(
      new StateStoreError({
        message: `The state store's Cloud KMS key '${name}' was not found`,
      }),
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
        message: `The state store's Cloud KMS key '${name}' primary version is ${key.primary?.state ?? "missing"}; enable it, or provide GCP.stateEncryption() with another key.`,
      }),
    );
  }
  return Effect.succeed(key.name ?? name);
};

/**
 * Observe-then-ensure a state store's own Cloud KMS key ring and symmetric
 * `ENCRYPT_DECRYPT` key: create either if missing (tolerating create races),
 * wait for the primary version to become `ENABLED`, and return its resource
 * name.
 */
export const ensureStateKey = Effect.fn("GCP.state.ensureKey")(function* (
  project: string,
  location: string,
  name?: string,
) {
  const ringName = keyRingName(project, location);
  const existingRing = yield* getKeyRing(ringName);
  if (existingRing === undefined) {
    yield* Effect.logInfo(`GCP state store: creating Cloud KMS key ring ${ringName}`);
    yield* kms
      .createProjectsLocationsKeyRings({
        parent: `projects/${project}/locations/${location}`,
        keyRingId: DEFAULT_STATE_KEY_RING_ID,
      })
      .pipe(Effect.catchTag("Conflict", () => Effect.void));
  }

  const keyId = createStateKeyId(name);
  const fullName = createStateKeyName(project, location, name);
  let key = yield* getCryptoKey(fullName);
  if (key === undefined) {
    yield* Effect.logInfo(`GCP state store: creating Cloud KMS key ${fullName}`);
    const now = yield* Clock.currentTimeMillis;
    const nextRotationTime = DateTime.formatIso(
      DateTime.makeUnsafe(now + ROTATION_PERIOD_SECONDS * 1000),
    );
    key = yield* kms
      .createProjectsLocationsKeyRingsCryptoKeys({
        parent: ringName,
        cryptoKeyId: keyId,
        purpose: "ENCRYPT_DECRYPT",
        versionTemplate: {
          algorithm: "GOOGLE_SYMMETRIC_ENCRYPTION",
          protectionLevel: "SOFTWARE",
        },
        rotationPeriod: `${ROTATION_PERIOD_SECONDS}s`,
        nextRotationTime,
      })
      .pipe(Effect.catchTag("Conflict", () => getCryptoKey(fullName)));
  }
  if (key?.primary?.state === "PENDING_GENERATION") {
    key = yield* waitPrimaryEnabled(fullName);
  }
  return yield* assertUsableKey(fullName, key);
});

/**
 * The resource name of the Cloud KMS key used to wrap state data keys:
 * `cryptoKeyName` when given, otherwise the store's own key
 * (`alchemy-state` / `alchemy-state-<name>`), created on first use (in CI,
 * only with `--yes`, like the store's other resources).
 */
export const resolveStateKey = Effect.fn("GCP.state.resolveKey")(function* (options: {
  readonly cryptoKeyName?: string;
  readonly location?: string;
  readonly name?: string;
  readonly store: Provisioning.StoreRef;
}) {
  if (options.cryptoKeyName !== undefined) {
    const key = yield* getCryptoKey(options.cryptoKeyName);
    return yield* assertUsableKey(options.cryptoKeyName, key);
  }
  const { project, region } = yield* GcpEnvironment.current;
  const location = (options.location ?? region).toLowerCase();
  const fullName = createStateKeyName(project, location, options.name);
  const existing = yield* getCryptoKey(fullName);
  if (existing?.purpose === "ENCRYPT_DECRYPT" && existing.primary?.state === "ENABLED") {
    return existing.name ?? fullName;
  }
  return yield* Provisioning.deployMissing(
    {
      ...options.store,
      label: `State store Cloud KMS key '${fullName}'`,
      incomplete: existing !== undefined,
    },
    ensureStateKey(project, location, options.name),
  );
});

/** Base64-encoded AAD binding each wrapped data key to its stack and stage. */
export const scopeAad = (scope: SealingScope): string =>
  Buffer.from(`alchemy:${scope.stack}\u0000${scope.stage}`, "utf8").toString("base64");

/** Encode a Cloud KMS wrapped data key (key resource name + ciphertext) as opaque base64. */
export const encodeWrappedKey = (key: string, ciphertext: string): string =>
  Buffer.from(JSON.stringify({ key, ciphertext }), "utf8").toString("base64");

/** Decode a Cloud KMS wrapped data key produced by {@link encodeWrappedKey}. */
export const decodeWrappedKey = (
  wrapped: string,
): { readonly key: string; readonly ciphertext: string } | undefined => {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(wrapped, "base64").toString("utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "key" in parsed &&
      "ciphertext" in parsed &&
      typeof parsed.key === "string" &&
      typeof parsed.ciphertext === "string" &&
      parsed.key.length > 0 &&
      parsed.ciphertext.length > 0
    ) {
      return { key: parsed.key, ciphertext: parsed.ciphertext };
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const unwrapText = (value: string | Redacted.Redacted<string> | undefined): string | undefined =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

/**
 * State encryption over Cloud KMS: generates a fresh 256-bit data key
 * locally, wraps it with `cryptoKeys.encrypt` bound to the stage via
 * `additionalAuthenticatedData`, and unwraps with `cryptoKeys.decrypt`.
 * Because the wrapped envelope records the CryptoKey resource name that
 * encrypted it, records sealed under an earlier key stay readable after key
 * rotation.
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
      const plaintext = yield* Effect.sync(() => randomBytes(DATA_KEY_BYTES));
      const encrypted = yield* run(
        kms.encryptProjectsLocationsKeyRingsCryptoKeys({
          name,
          plaintext: Redacted.make(plaintext.toString("base64")),
          additionalAuthenticatedData: scopeAad(scope),
        }),
      );
      if (encrypted.ciphertext === undefined || encrypted.ciphertext === "") {
        return yield* new StateStoreError({ message: "Cloud KMS returned no ciphertext" });
      }
      return {
        plaintext: new Uint8Array(plaintext),
        wrapped: encodeWrappedKey(name, encrypted.ciphertext),
      };
    }),
  unwrap: (wrapped, scope) =>
    Effect.gen(function* () {
      const envelope = decodeWrappedKey(wrapped);
      if (envelope === undefined) {
        return yield* new StateStoreError({
          message: "Sealed state holds a malformed Cloud KMS wrapped data key",
        });
      }
      const decrypted = yield* run(
        kms.decryptProjectsLocationsKeyRingsCryptoKeys({
          name: envelope.key,
          ciphertext: envelope.ciphertext,
          additionalAuthenticatedData: scopeAad(scope),
        }),
      );
      const plaintext = unwrapText(decrypted.plaintext);
      if (plaintext === undefined) {
        return yield* new StateStoreError({ message: "Cloud KMS returned no plaintext data key" });
      }
      return new Uint8Array(Buffer.from(plaintext, "base64"));
    }),
});
