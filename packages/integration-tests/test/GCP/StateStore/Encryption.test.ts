import * as GCP from "@alchemy.run/gcp";
import { makeGcsState } from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import {
  createStateKeyName,
  decodeWrappedKey,
  encodeWrappedKey,
  KMS_STATE_ENCRYPTION_ID,
  scopeAad,
} from "@alchemy.run/gcp/StateStore/Key";
import { makeObjectMedia } from "@alchemy.run/gcp/Storage/ObjectMedia";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as kms from "@distilled.cloud/gcp/cloudkms_v1";
import type { PersistedState, ResourceState, StateService } from "alchemy/State";
import { State } from "alchemy/State/State";
import { SEALED_PREFIX } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { KEY_RING_ID, kmsTestId } from "../KMS/common.ts";

const { test } = Test.make({ providers: GCP.providers() });

const STACK = "GcsEncryptedStateTest";
const PREFIX = "enc";
const HEADER = `${SEALED_PREFIX}${KMS_STATE_ENCRYPTION_ID}:`;

const tags = ["provider:gcp", "provider:gcp:kms", "provider:gcp:statestore", "live"];

const record = (fqn: string, attr: Record<string, unknown>): ResourceState =>
  ({
    resourceType: "test:resource",
    namespace: undefined,
    fqn,
    logicalId: fqn,
    instanceId: `instance-${fqn}`,
    providerVersion: 1,
    status: "created",
    downstream: [],
    bindings: [],
    props: {},
    attr,
  }) as ResourceState;

/** Use a store for as long as `use` runs, then release its lease. */
const withStore = <A, E, R, RL>(
  layer: Layer.Layer<State, never, RL>,
  use: (state: StateService) => Effect.Effect<A, E, R>,
) => State.pipe(Effect.flatten, Effect.flatMap(use), Effect.provide(layer));

const attrOf = (state: PersistedState | undefined) => (state as ResourceState).attr!;

const secretOf = (state: PersistedState | undefined, field: string) =>
  Redacted.value(attrOf(state)[field] as Redacted.Redacted<string>);

/** A record as Cloud Storage holds it. */
const rawRecord = Effect.fn(function* (bucket: string, stage: string, fqn: string) {
  const media = yield* makeObjectMedia;
  const raw = yield* media.download({
    bucket,
    object: `${PREFIX}/${STACK}/${stage}/${fqn}.json`,
  });
  return new TextDecoder().decode(raw.body);
});

/** The Cloud KMS key named in a sealed record's header. */
const sealingKey = (text: string) =>
  decodeWrappedKey(text.slice(HEADER.length, text.indexOf("\n")))?.key;

describe("Cloud KMS state encryption helpers", { tags: ["provider:gcp", "unit"] }, () => {
  it("a wrapped data key carries the key that wrapped it", () => {
    const key =
      "projects/p/locations/europe-north1/keyRings/alchemy-state/cryptoKeys/alchemy-state";
    const ciphertext = "CiQA1234567890+/==";
    const wrapped = encodeWrappedKey(key, ciphertext);
    // It sits in a `:`-separated header line.
    expect(wrapped).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(decodeWrappedKey(wrapped)).toEqual({ key, ciphertext });
    expect(decodeWrappedKey("not-valid-base64-json")).toBeUndefined();
    expect(
      decodeWrappedKey(Buffer.from(JSON.stringify({ key: "", ciphertext })).toString("base64")),
    ).toBeUndefined();
    expect(
      decodeWrappedKey(Buffer.from(JSON.stringify({ key })).toString("base64")),
    ).toBeUndefined();
  });

  it("a store's own key is named after the store", () => {
    expect(createStateKeyName("my-proj", "europe-north1")).toBe(
      "projects/my-proj/locations/europe-north1/keyRings/alchemy-state/cryptoKeys/alchemy-state",
    );
    expect(createStateKeyName("my-proj", "europe-north1", "prod")).toBe(
      "projects/my-proj/locations/europe-north1/keyRings/alchemy-state/cryptoKeys/alchemy-state-prod",
    );
  });

  it("each stage has its own authenticated data", () => {
    const aad = (stack: string, stage: string) => scopeAad({ stack, stage }).toString("hex");
    expect(aad("app", "prod")).toBe(aad("app", "prod"));
    expect(aad("app", "prod")).not.toBe(aad("app", "staging"));
    // No stack and stage pair reads as another.
    expect(aad("a", "b-c")).not.toBe(aad("a-b", "c"));
  });
});

test.provider(
  "a Cloud Storage state store keeps secrets encrypted under an existing Cloud KMS key",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { bucket, key } = yield* stack.deploy(
        Effect.gen(function* () {
          // Cloud KMS never deletes a key ring or a key: reuse the standing ones.
          const ring = yield* GCP.KMS.KeyRing("StateEncRing", {
            keyRingId: KEY_RING_ID,
            location: "us-central1",
          });
          const key = yield* GCP.KMS.CryptoKey("StateEncKey", {
            keyRing: ring.name,
            cryptoKeyId: kmsTestId("state-enc"),
            purpose: "ENCRYPT_DECRYPT",
          });
          const bucket = yield* GCP.Storage.Bucket("EncryptedStateBucket", {
            forceDestroy: true,
          });
          return { bucket, key };
        }),
      );

      const stage = "sealed";
      const secret = "gcp-kms-sealed-secret-0123456789";
      const sealed = record("Sealed", { password: Redacted.make(secret), name: "visible" });
      const store = { bucketName: bucket.bucketName, prefix: PREFIX };

      yield* withStore(
        GCP.state(store).pipe(Layer.provide(GCP.stateEncryption({ kmsKeyName: key.name }))),
        Effect.fn(function* (state) {
          yield* state.set({ stack: STACK, stage, fqn: sealed.fqn, value: sealed });
          const read = yield* state.get({ stack: STACK, stage, fqn: sealed.fqn });
          expect(secretOf(read, "password")).toBe(secret);
          expect(attrOf(read).name).toBe("visible");
        }),
      );

      // What the bucket holds: the secret encrypted, the rest readable.
      const text = yield* rawRecord(bucket.bucketName, stage, sealed.fqn);
      expect(text.startsWith(HEADER)).toBe(true);
      expect(sealingKey(text)).toBe(key.name);
      expect(text).not.toContain(secret);
      expect(text).toMatch(/"name":\s*"visible"/);

      // A data key is bound to its stage: Cloud KMS refuses it for another.
      const envelope = decodeWrappedKey(text.slice(HEADER.length, text.indexOf("\n")))!;
      const foreign = yield* kms
        .decryptProjectsLocationsKeyRingsCryptoKeys({
          name: envelope.key,
          ciphertext: envelope.ciphertext,
          additionalAuthenticatedData: scopeAad({ stack: STACK, stage: "other" }).toString(
            "base64",
          ),
        })
        .pipe(Effect.flip);
      expect(foreign._tag).toBe("BadRequest");

      // A store without the layer refuses the record instead of misreading it.
      const refused = yield* makeGcsState(store).pipe(
        Effect.flatMap((unencrypted) => unencrypted.get({ stack: STACK, stage, fqn: sealed.fqn })),
        Effect.flip,
        Effect.scoped,
      );
      expect(refused.message).toContain(`encrypted with '${KMS_STATE_ENCRYPTION_ID}'`);

      // Turning encryption off decrypts what is there and writes plaintext.
      yield* withStore(
        GCP.state(store).pipe(
          Layer.provide(GCP.stateEncryption({ kmsKeyName: key.name, disable: true })),
        ),
        Effect.fn(function* (state) {
          const read = yield* state.get({ stack: STACK, stage, fqn: sealed.fqn });
          expect(secretOf(read, "password")).toBe(secret);
          const plain = record("Plain", { password: Redacted.make(secret) });
          yield* state.set({ stack: STACK, stage, fqn: plain.fqn, value: plain });
          const written = yield* rawRecord(bucket.bucketName, stage, plain.fqn);
          expect(written.startsWith(SEALED_PREFIX)).toBe(false);
        }),
      );

      yield* stack.destroy();
    }),
  { tags, timeout: 240_000 },
);

// Cloud KMS never deletes a key, so every run adopts this one store name's
// key rather than leaving a billed key behind per user and worktree.
const OWN_KEY_STORE = "kms-test";

test.provider(
  "a named Cloud Storage state store's own key is created, restored and kept rotating",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const bucket = yield* stack.deploy(
        GCP.Storage.Bucket("OwnKeyStateBucket", { forceDestroy: true }),
      );
      const { project, region } = yield* GcpEnvironment.current;
      const keyName = createStateKeyName(project, region, OWN_KEY_STORE);
      const stage = "own-key";
      const secret = "gcp-kms-own-key-secret-0123456789";
      // The layer is given no name: it takes the store's.
      const layer = () =>
        GCP.state({ name: OWN_KEY_STORE, bucketName: bucket.bucketName, prefix: PREFIX }).pipe(
          Layer.provide(GCP.stateEncryption()),
        );
      const seal = (fqn: string) =>
        withStore(layer(), (state) =>
          state.set({
            stack: STACK,
            stage,
            fqn,
            value: record(fqn, { password: Redacted.make(secret) }),
          }),
        );
      const getKey = kms.getProjectsLocationsKeyRingsCryptoKeys({ name: keyName });
      const turnRotationOff = kms.patchProjectsLocationsKeyRingsCryptoKeys({
        name: keyName,
        updateMask: "rotationPeriod,nextRotationTime",
      });

      yield* seal("First");
      const first = yield* rawRecord(bucket.bucketName, stage, "First");
      expect(sealingKey(first)).toBe(keyName);
      const created = yield* getKey;
      expect(created.purpose).toBe("ENCRYPT_DECRYPT");
      expect(created.primary?.state).toBe("ENABLED");
      expect(created.rotationPeriod).toBe("31536000s");

      // Rotation turned off on a working key is turned back on.
      yield* turnRotationOff;
      expect((yield* getKey).rotationPeriod).toBeUndefined();
      yield* seal("Second");
      expect((yield* getKey).rotationPeriod).toBe("31536000s");

      // The key's primary version scheduled for destruction, with rotation
      // off: nothing can seal or open a secret until it is restored.
      yield* turnRotationOff;
      yield* kms.destroyProjectsLocationsKeyRingsCryptoKeysCryptoKeyVersions({
        name: created.primary!.name!,
        body: {},
      });
      expect((yield* getKey).primary?.state).toBe("DESTROY_SCHEDULED");

      yield* seal("Third");
      const restored = yield* getKey;
      expect(restored.primary?.name).toBe(created.primary!.name);
      expect(restored.primary?.state).toBe("ENABLED");
      expect(restored.rotationPeriod).toBe("31536000s");
      // Secrets sealed before the version was scheduled still open.
      yield* withStore(
        layer(),
        Effect.fn(function* (state) {
          for (const fqn of ["First", "Second", "Third"]) {
            expect(secretOf(yield* state.get({ stack: STACK, stage, fqn }), "password")).toBe(
              secret,
            );
          }
        }),
      );

      yield* stack.destroy();
    }),
  // One key for every run: two at once would undo each other's steps.
  { tags, timeout: 240_000, exclusive: "gcp:state-kms-test-key" },
);
