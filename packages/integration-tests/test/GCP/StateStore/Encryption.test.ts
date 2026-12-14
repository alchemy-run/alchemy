import * as GCP from "@alchemy.run/gcp";
import { makeGcsState } from "@alchemy.run/gcp";
import {
  createStateKeyId,
  createStateKeyName,
  decodeWrappedKey,
  encodeWrappedKey,
  KMS_STATE_ENCRYPTION_ID,
  scopeAad,
} from "@alchemy.run/gcp/StateStore/Key";
import { makeObjectMedia } from "@alchemy.run/gcp/Storage/ObjectMedia";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import type { ResourceState } from "alchemy/State";
import { State } from "alchemy/State/State";
import { SEALED_PREFIX } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: GCP.providers() });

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

describe("GCP Cloud KMS state encryption helpers", { tags: ["unit", "local"] }, () => {
  it("encodes and decodes wrapped Cloud KMS key envelopes", () => {
    const key =
      "projects/p/locations/europe-north1/keyRings/alchemy-state/cryptoKeys/alchemy-state";
    const ciphertext = "CiQA1234567890+/==";
    const wrapped = encodeWrappedKey(key, ciphertext);
    expect(wrapped).not.toContain("\n");
    expect(wrapped).not.toContain(":");
    expect(decodeWrappedKey(wrapped)).toEqual({ key, ciphertext });
    expect(decodeWrappedKey("not-valid-base64-json")).toBeUndefined();
    expect(
      decodeWrappedKey(Buffer.from(JSON.stringify({ key: "", ciphertext })).toString("base64")),
    ).toBeUndefined();
  });

  it("derives deterministic state key names and stage-bound AAD", () => {
    expect(createStateKeyId()).toBe("alchemy-state");
    expect(createStateKeyId("prod")).toBe("alchemy-state-prod");
    expect(createStateKeyName("my-proj", "europe-north1")).toBe(
      "projects/my-proj/locations/europe-north1/keyRings/alchemy-state/cryptoKeys/alchemy-state",
    );
    expect(scopeAad({ stack: "app", stage: "prod" })).not.toBe(
      scopeAad({ stack: "app", stage: "staging" }),
    );
  });
});

test.provider(
  "seals Redacted state secrets in Cloud Storage with Cloud KMS",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { bucket, key } = yield* stack.deploy(
        Effect.gen(function* () {
          const ring = yield* GCP.KMS.KeyRing("StateEncRing", {});
          const key = yield* GCP.KMS.CryptoKey("StateEncKey", {
            keyRing: ring.name,
            purpose: "ENCRYPT_DECRYPT",
          });
          const bucket = yield* GCP.Storage.Bucket("EncryptedStateBucket", {
            forceDestroy: true,
          });
          return { bucket, key };
        }),
      );

      const stackName = "GcsEncryptedStateTest";
      const stage = "sealed";
      const secret = "gcp-kms-sealed-secret-0123456789";
      const sealed = record("Sealed", { password: Redacted.make(secret), name: "visible" });

      const state = yield* State.pipe(
        Effect.flatten,
        Effect.provide(
          GCP.state({ bucketName: bucket.bucketName, prefix: "enc" }).pipe(
            Layer.provide(GCP.stateEncryption({ cryptoKeyName: key.name })),
          ),
        ),
      );
      yield* state.set({ stack: stackName, stage, fqn: sealed.fqn, value: sealed });

      const read = (yield* state.get({
        stack: stackName,
        stage,
        fqn: sealed.fqn,
      })) as ResourceState;
      expect(Redacted.value(read.attr!.password as Redacted.Redacted<string>)).toBe(secret);
      expect(read.attr!.name).toBe("visible");

      // Raw GCS object holds ciphertext under the gcp-kms header, never the secret.
      const media = yield* makeObjectMedia;
      const raw = yield* media.download({
        bucket: bucket.bucketName,
        object: `enc/${stackName}/${stage}/${sealed.fqn}.json`,
      });
      const text = new TextDecoder().decode(raw.body);
      expect(text.startsWith(`${SEALED_PREFIX}${KMS_STATE_ENCRYPTION_ID}:`)).toBe(true);
      expect(text).not.toContain(secret);
      expect(text).toContain('"name":"visible"');

      // Reading without StateEncryption fails clearly.
      const unencrypted = yield* makeGcsState({ bucketName: bucket.bucketName, prefix: "enc" });
      const refused = yield* unencrypted
        .get({ stack: stackName, stage, fqn: sealed.fqn })
        .pipe(Effect.flip);
      expect(refused.message).toContain(`encrypted with '${KMS_STATE_ENCRYPTION_ID}'`);

      yield* stack.destroy();
    }),
  {
    tags: ["provider:gcp", "provider:gcp:kms", "provider:gcp:statestore", "live"],
    timeout: 240_000,
  },
);
