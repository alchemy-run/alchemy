import { StateStoreError } from "alchemy/State/State";
import { StateEncryption } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LogLevel from "effect/LogLevel";
import * as References from "effect/References";
import { kmsKeyring, resolveStateKey, type KmsDeps } from "./Key.ts";
import { stateEnvironment } from "./State.ts";

export interface StateEncryptionOptions {
  /**
   * Full Cloud KMS CryptoKey resource name
   * (`projects/{project}/locations/{location}/keyRings/{keyRing}/cryptoKeys/{cryptoKey}`).
   *
   * @default `projects/{project}/locations/{location}/keyRings/alchemy-state/cryptoKeys/alchemy-state` (`alchemy-state-<name>` with `name`), created on first use
   */
  readonly cryptoKeyName?: string;
  /**
   * Cloud KMS location for the auto-created key ring when `cryptoKeyName` is
   * omitted (e.g. `"global"`, `"europe-north1"`, `"us-central1"`).
   *
   * @default the ambient GCP region
   */
  readonly location?: string;
  /**
   * Use the key of the GCP state store of this name (`alchemy-state-<name>`).
   */
  readonly name?: string;
  /**
   * Turn encryption off: write secrets in plaintext again, and decrypt each
   * stage's encrypted secrets as it loads. Deploy every stage with this set,
   * then remove the layer.
   *
   * @default false
   */
  readonly disable?: boolean;
}

const toError = (cause: { readonly _tag?: string; readonly message?: string }) =>
  cause._tag === "StateStoreError"
    ? (cause as StateStoreError)
    : new StateStoreError({ message: cause.message ?? `Cloud KMS error: ${cause._tag}` });

/**
 * Run with Debug and Trace logs suppressed so KMS responses carrying plaintext
 * data keys never reach SDK debug logs.
 */
const withoutSdkDebugLogs = Effect.updateService(References.MinimumLogLevel, (level) =>
  LogLevel.isLessThan(level, "Info") ? "Info" : level,
);

/**
 * Encrypt the secrets in any state store with Google Cloud KMS.
 *
 * Each secret (a `Redacted` value: a minted token, a `Random` value) is
 * encrypted with AES-256-GCM under a fresh 256-bit data key before the store
 * writes it, so the store only ever holds ciphertext. The data key is wrapped
 * with Cloud KMS (`cloudkms.cryptoKeyVersions.useToEncrypt`) and bound to its
 * stack and stage through `additionalAuthenticatedData`, once per stage per
 * deploy. Every other value in a record stays readable, so plans and
 * `alchemy state` keep working.
 *
 * Reading secrets back takes `cloudkms.cryptoKeyVersions.useToDecrypt` on the
 * key (`roles/cloudkms.cryptoKeyDecrypter`), and writing them takes
 * `cloudkms.cryptoKeyVersions.useToEncrypt`
 * (`roles/cloudkms.cryptoKeyEncrypterDecrypter`).
 *
 * ### Encrypting a Cloud Storage State Store
 * **Example:** GCP state store with its own auto-provisioned Cloud KMS key
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as GCP from "@alchemy.run/gcp";
 * import * as Layer from "effect/Layer";
 *
 * const Stack = Alchemy.Stack(
 *   "my-stack",
 *   {
 *     providers: GCP.providers(),
 *     state: GCP.state().pipe(Layer.provide(GCP.stateEncryption())),
 *   },
 *   Effect.gen(function* () {
 *     // ...
 *   }),
 * );
 * ```
 *
 * **Example:** GCP state store under an existing Cloud KMS CryptoKey
 * ```typescript
 * const stateStore = GCP.state().pipe(
 *   Layer.provide(
 *     GCP.stateEncryption({
 *       cryptoKeyName:
 *         "projects/my-project/locations/europe-north1/keyRings/infra/cryptoKeys/state",
 *     }),
 *   ),
 * );
 * ```
 *
 * ### Turning Encryption Off
 * Decrypting needs the key, so turn encryption off with the layer still in
 * place: set `disable`, deploy every stage (each decrypts its secrets as it
 * loads), then remove the layer. A stage still encrypted fails to load without
 * the layer, and says so.
 *
 * **Example:** Decrypting a store's secrets before removing encryption
 * ```typescript
 * state: GCP.state().pipe(Layer.provide(GCP.stateEncryption({ disable: true }))),
 * ```
 *
 * @layer
 * @provides StateEncryption
 * @product KMS
 */
export const stateEncryption = (options: StateEncryptionOptions = {}) =>
  Layer.effect(
    StateEncryption,
    Effect.gen(function* () {
      // Captured under `withoutSdkDebugLogs`: KMS responses hold data keys.
      const context = yield* Effect.context<KmsDeps>();
      const run = <A, E extends { readonly _tag?: string; readonly message?: string }>(
        effect: Effect.Effect<A, E, KmsDeps>,
      ) => effect.pipe(Effect.provideContext(context), Effect.mapError(toError));
      const keyName = yield* Effect.suspend(() =>
        resolveStateKey({
          cryptoKeyName: options.cryptoKeyName,
          location: options.location,
          name: options.name,
          store: {
            backend: "gcp",
            flags: { name: options.name },
            label: "GCP state encryption",
            configured: options.cryptoKeyName !== undefined,
          },
        }),
      ).pipe(Effect.provideContext(context), Effect.mapError(toError), Effect.cached);
      const keyring = kmsKeyring(keyName, run);
      return options.disable === true ? { ...keyring, decryptOnly: true } : keyring;
    }).pipe(withoutSdkDebugLogs),
  ).pipe(Layer.provide(stateEnvironment()));
