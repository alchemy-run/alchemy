import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { reveal } from "../../../Utils/Reveal.ts";
import { recordAuditLogs } from "../../auditLogs.ts";
import { outcome, probeParam, serveProbes } from "../../bindingHost.ts";
import { KEY_RING_ID, kmsTestId } from "../common.ts";

/** Key ring every fixture key lives in; the key-ring bindings are granted on it. */
export const Keys = GCP.KMS.KeyRing("Keys", {
  keyRingId: KEY_RING_ID,
  location: "us-central1",
});

const key = (id: string, props: Omit<GCP.KMS.CryptoKeyProps, "keyRing" | "cryptoKeyId"> = {}) =>
  Effect.gen(function* () {
    const ring = yield* Keys;
    return yield* GCP.KMS.CryptoKey(id, {
      ...props,
      keyRing: ring.name,
      cryptoKeyId: kmsTestId(`binding-${id.toLowerCase()}`),
    });
  });

/** Key the bindings are granted on (roles/cloudkms.cryptoKey{En,De}crypter). */
export const Cipher = Effect.gen(function* () {
  const ring = yield* Keys;
  return yield* GCP.KMS.CryptoKey("Cipher", {
    keyRing: ring.name,
    cryptoKeyId: kmsTestId("binding"),
  });
});

/** Symmetric key whose versions the version-management bindings drive. */
export const Versions = key("Versions");
export const Signer = key("Signer", {
  purpose: "ASYMMETRIC_SIGN",
  versionTemplate: { algorithm: "EC_SIGN_P256_SHA256" },
});
export const Unwrapper = key("Unwrapper", {
  purpose: "ASYMMETRIC_DECRYPT",
  versionTemplate: { algorithm: "RSA_DECRYPT_OAEP_2048_SHA256" },
});
export const Raw = key("Raw", {
  purpose: "RAW_ENCRYPT_DECRYPT",
  versionTemplate: { algorithm: "AES_256_GCM" },
});
export const Kem = key("Kem", {
  purpose: "KEY_ENCAPSULATION",
  versionTemplate: { algorithm: "ML_KEM_768" },
});

export const Wrap = Effect.gen(function* () {
  const ring = yield* Keys;
  return yield* GCP.KMS.ImportJob("Wrap", {
    keyRing: ring.name,
    importJobId: kmsTestId("binding-wrap"),
    importMethod: "RSA_OAEP_3072_SHA256_AES_256",
    protectionLevel: "SOFTWARE",
  });
});

/** A MAC key, and the version the MAC bindings are granted on (roles/cloudkms.{signer,verifier}). */
export const MacKey = key("Mac", {
  purpose: "MAC",
  versionTemplate: { algorithm: "HMAC_SHA256" },
  skipInitialVersionCreation: true,
});

export const MacVersion = Effect.gen(function* () {
  const key = yield* MacKey;
  return yield* GCP.KMS.CryptoKeyVersion("MacVersion", { cryptoKey: key.name });
});

/**
 * Effect-native Cloud Run service exercising every KMS binding as its own
 * runtime service account. Deployed from {@link ../Bindings.test.ts}.
 */

/** Bucket the audit-log consumers record entries in. */
export const AuditMarkers = GCP.Storage.Bucket("AuditMarkers", {
  location: "US-CENTRAL1",
  forceDestroy: true,
});

export default class KmsBindingsHost extends GCP.Function<KmsBindingsHost>()(
  "KmsBindingsHost",
  { main: import.meta.url, invokerIamDisabled: true },
  Effect.gen(function* () {
    const putMarker = yield* GCP.Storage.PutObject(AuditMarkers);
    yield* GCP.KMS.consumeKeyRingAuditLogs(
      Keys,
      { methods: ["SetIamPolicy"] },
      recordAuditLogs("keyRing", putMarker),
    );
    yield* GCP.KMS.consumeCryptoKeyAuditLogs(
      Versions,
      { methods: ["SetIamPolicy"] },
      recordAuditLogs("cryptoKey", putMarker),
    );
    yield* GCP.KMS.consumeImportJobAuditLogs(
      Wrap,
      { methods: ["SetIamPolicy"] },
      recordAuditLogs("importJob", putMarker),
    );
    const encrypt = yield* GCP.KMS.Encrypt(Cipher);
    const decrypt = yield* GCP.KMS.Decrypt(Cipher);
    const macSign = yield* GCP.KMS.MacSign(MacVersion);
    const macVerify = yield* GCP.KMS.MacVerify(MacVersion);
    const plaintext = btoa("alchemy-kms-binding");

    const getKeyRing = yield* GCP.KMS.GetKeyRing(Keys);
    const listCryptoKeys = yield* GCP.KMS.ListKeyRingCryptoKeys(Keys);
    const listImportJobs = yield* GCP.KMS.ListKeyRingImportJobs(Keys);
    const getImportJob = yield* GCP.KMS.GetImportJob(Wrap);

    const getCryptoKey = yield* GCP.KMS.GetCryptoKey(Versions);
    const createVersion = yield* GCP.KMS.CreateCryptoKeyVersion(Versions);
    const listVersions = yield* GCP.KMS.ListCryptoKeyVersions(Versions);
    const getVersion = yield* GCP.KMS.GetCryptoKeyVersion(Versions);
    const patchVersion = yield* GCP.KMS.PatchCryptoKeyVersion(Versions);
    const updatePrimary = yield* GCP.KMS.UpdateCryptoKeyPrimaryVersion(Versions);
    const destroyVersion = yield* GCP.KMS.DestroyCryptoKeyVersion(Versions);
    const restoreVersion = yield* GCP.KMS.RestoreCryptoKeyVersion(Versions);
    const deleteVersion = yield* GCP.KMS.DeleteCryptoKeyVersion(Versions);

    const signerPublicKey = yield* GCP.KMS.GetPublicKey(Signer);
    const sign = yield* GCP.KMS.AsymmetricSign(Signer);
    const unwrapperPublicKey = yield* GCP.KMS.GetPublicKey(Unwrapper);
    const asymmetricDecrypt = yield* GCP.KMS.AsymmetricDecrypt(Unwrapper);
    const rawEncrypt = yield* GCP.KMS.RawEncrypt(Raw);
    const rawDecrypt = yield* GCP.KMS.RawDecrypt(Raw);
    const decapsulate = yield* GCP.KMS.Decapsulate(Kem);

    const version = probeParam("version");

    const listKeyRings = yield* GCP.KMS.ListKeyRings();
    const listEkmConnections = yield* GCP.KMS.ListEkmConnections();
    const listKeyHandles = yield* GCP.KMS.ListKeyHandles();
    const listRetiredResources = yield* GCP.KMS.ListRetiredResources();
    const listHsmInstances = yield* GCP.KMS.ListSingleTenantHsmInstances();

    return {
      fetch: serveProbes({
        project: Effect.gen(function* () {
          const location = "us-central1";
          const rings = yield* listKeyRings({ location, pageSize: 1000 });
          const ekm = yield* listEkmConnections({ location });
          const handles = yield* listKeyHandles({ location });
          const retired = yield* listRetiredResources({ location });
          const hsm = yield* listHsmInstances({ location });
          return {
            rings: (rings.keyRings ?? []).map((ring) => ring.name),
            rest: [ekm, handles, retired, hsm].map((page) => typeof page),
          };
        }),
        roundTrip: Effect.gen(function* () {
          const encrypted = yield* encrypt({ plaintext });
          const decrypted = yield* decrypt({ ciphertext: encrypted.ciphertext });
          return {
            plaintext,
            ciphertext: encrypted.ciphertext,
            decrypted: reveal(decrypted.plaintext ?? ""),
          };
        }),
        mac: Effect.gen(function* () {
          const { mac } = yield* macSign({ data: plaintext });
          const same = yield* macVerify({ data: plaintext, mac });
          const other = yield* macVerify({ data: btoa("another message"), mac });
          // Cloud KMS leaves `success` out when it is false.
          return {
            signed: typeof mac === "string",
            same: same.success === true,
            other: other.success === true,
          };
        }),
        keyRing: Effect.all({
          ring: getKeyRing(),
          keys: listCryptoKeys(),
          importJobs: listImportJobs(),
          importJob: getImportJob(),
        }),
        getCryptoKey: getCryptoKey(),
        createVersion: createVersion({}),
        listVersions: listVersions(),
        getVersion: Effect.flatMap(version, (cryptoKeyVersion) => getVersion({ cryptoKeyVersion })),
        updatePrimary: Effect.flatMap(version, (cryptoKeyVersionId) =>
          updatePrimary({ cryptoKeyVersionId }),
        ),
        disableVersion: Effect.flatMap(version, (cryptoKeyVersion) =>
          patchVersion({ cryptoKeyVersion, updateMask: "state", state: "DISABLED" }),
        ),
        destroyVersion: Effect.flatMap(version, (cryptoKeyVersion) =>
          destroyVersion({ cryptoKeyVersion, body: {} }),
        ),
        restoreVersion: Effect.flatMap(version, (cryptoKeyVersion) =>
          restoreVersion({ cryptoKeyVersion, body: {} }),
        ),
        // Only versions whose generation or import failed can be deleted.
        deleteVersion: Effect.flatMap(version, (cryptoKeyVersion) =>
          outcome(deleteVersion({ cryptoKeyVersion })),
        ),
        sign: Effect.gen(function* () {
          const cryptoKeyVersion = yield* version;
          const digest = yield* probeParam("digest");
          const publicKey = yield* signerPublicKey({ cryptoKeyVersion });
          const signed = yield* sign({
            cryptoKeyVersion,
            digest: { sha256: digest },
          });
          return { pem: publicKey.pem, signature: signed.signature };
        }),
        unwrapperPublicKey: Effect.flatMap(version, (cryptoKeyVersion) =>
          unwrapperPublicKey({ cryptoKeyVersion }),
        ),
        asymmetricDecrypt: Effect.gen(function* () {
          const cryptoKeyVersion = yield* version;
          const ciphertext = yield* probeParam("ciphertext");
          return yield* asymmetricDecrypt({ cryptoKeyVersion, ciphertext });
        }),
        raw: Effect.gen(function* () {
          const cryptoKeyVersion = yield* version;
          const additionalAuthenticatedData = btoa("aad");
          const encrypted = yield* rawEncrypt({
            cryptoKeyVersion,
            plaintext,
            additionalAuthenticatedData,
          });
          const decrypted = yield* rawDecrypt({
            cryptoKeyVersion,
            ciphertext: encrypted.ciphertext,
            initializationVector: encrypted.initializationVector,
            tagLength: encrypted.tagLength,
            additionalAuthenticatedData,
          });
          return { plaintext, decrypted: decrypted.plaintext };
        }),
        // Encapsulating needs an ML-KEM client; a malformed ciphertext proves
        // the call is authorized and reaches the key.
        decapsulate: Effect.flatMap(version, (cryptoKeyVersion) =>
          outcome(
            decapsulate({
              cryptoKeyVersion,
              ciphertext: btoa("not-a-kem-ciphertext"),
            }),
          ),
        ),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        GCP.KMS.ListKeyRingsHttp,
        GCP.KMS.ListEkmConnectionsHttp,
        GCP.KMS.ListKeyHandlesHttp,
        GCP.KMS.ListRetiredResourcesHttp,
        GCP.KMS.ListSingleTenantHsmInstancesHttp,
        GCP.Logging.AuditLogEventSourceLive.pipe(Layer.provideMerge(GCP.Run.TopicEventSource)),
        GCP.Storage.PutObjectHttp,
        GCP.KMS.EncryptHttp,
        GCP.KMS.DecryptHttp,
        GCP.KMS.GetKeyRingHttp,
        GCP.KMS.ListKeyRingCryptoKeysHttp,
        GCP.KMS.ListKeyRingImportJobsHttp,
        GCP.KMS.GetImportJobHttp,
        GCP.KMS.GetCryptoKeyHttp,
        GCP.KMS.CreateCryptoKeyVersionHttp,
        GCP.KMS.ListCryptoKeyVersionsHttp,
        GCP.KMS.GetCryptoKeyVersionHttp,
        GCP.KMS.PatchCryptoKeyVersionHttp,
        GCP.KMS.UpdateCryptoKeyPrimaryVersionHttp,
        GCP.KMS.DestroyCryptoKeyVersionHttp,
        GCP.KMS.RestoreCryptoKeyVersionHttp,
        GCP.KMS.DeleteCryptoKeyVersionHttp,
        GCP.KMS.GetPublicKeyHttp,
        GCP.KMS.AsymmetricSignHttp,
        GCP.KMS.AsymmetricDecryptHttp,
        GCP.KMS.MacSignHttp,
        GCP.KMS.MacVerifyHttp,
        GCP.KMS.RawEncryptHttp,
        GCP.KMS.RawDecryptHttp,
        GCP.KMS.DecapsulateHttp,
      ),
    ),
  ),
) {}
