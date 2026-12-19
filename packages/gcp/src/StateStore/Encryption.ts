import { StateStoreError } from "alchemy/State/State";
import { StateEncryption } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LogLevel from "effect/LogLevel";
import * as References from "effect/References";
import { kmsKeyring, resolveStateKey, StateKmsKey, type KmsDeps } from "./Key.ts";
import { stateEnvironment } from "./State.ts";

export interface StateEncryptionOptions {
  /**
   * The Cloud KMS key data keys are wrapped with, by resource name:
   * `projects/{project}/locations/{location}/keyRings/{keyRing}/cryptoKeys/{cryptoKey}`.
   * It must be a symmetric `ENCRYPT_DECRYPT` key.
   *
   * @default `projects/{project}/locations/{location}/keyRings/alchemy-state/cryptoKeys/alchemy-state` (`alchemy-state-<name>` with `name`), created on first use
   */
  readonly kmsKeyName?: string;
  /**
   * The Cloud KMS location of the key the layer creates, e.g.
   * `"europe-north1"` or `"global"`. Ignored with `kmsKeyName`.
   *
   * @default the profile's region, else `us-central1`
   */
  readonly location?: string;
  /**
   * Use the key of the GCP state store of this name. Provided to a GCP
   * store, the layer uses that store's key unless this or `kmsKeyName` says
   * otherwise; provided to any other store, the project's default store key.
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
 * Raise the log floor to Info: the SDK logs request and response bodies at
 * Debug, and Cloud KMS bodies hold data keys.
 */
const withoutSdkDebugLogs = Effect.updateService(References.MinimumLogLevel, (level) =>
  LogLevel.isLessThan(level, "Info") ? "Info" : level,
);

/**
 * Encrypt the secrets in any state store with Google Cloud KMS.
 *
 * Each secret (a `Redacted` value: a minted token, a `Random` value) is
 * encrypted with AES-256-GCM under a data key before the store writes it,
 * so the store only ever holds ciphertext. A deploy wraps one data key per
 * stage with Cloud KMS. Every other value in a record stays readable, so
 * plans and `alchemy state` keep working.
 *
 * Reading the secrets back takes `cloudkms.cryptoKeyVersions.useToDecrypt`
 * on the key, and writing them `cloudkms.cryptoKeyVersions.useToEncrypt`
 * (`roles/cloudkms.cryptoKeyEncrypterDecrypter` grants both). Each data key
 * is bound to its stack and stage, so one stage's key never opens another's
 * secrets. Cloud KMS grants access per key, not per stage: give stages that
 * different people may read their own `kmsKeyName`.
 *
 * Left to create its key, the layer puts `alchemy-state` in the
 * `alchemy-state` key ring of the profile's region, rotated yearly. Cloud
 * KMS never deletes a key or key ring, and bills each key version, so the
 * key outlives the store.
 *
 * ### Encrypting the Cloud Storage State Store
 * **Example:** The store's own key, created on first use
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as GCP from "@alchemy.run/gcp";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * export default Alchemy.Stack(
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
 * **Example:** A named store, encrypted with its own key
 * ```typescript
 * // The key is `alchemy-state-platform`.
 * const stateStore = GCP.state({ name: "platform" }).pipe(
 *   Layer.provide(GCP.stateEncryption()),
 * );
 * ```
 *
 * **Example:** Your own Cloud KMS key
 * ```typescript
 * const stateStore = GCP.state().pipe(
 *   Layer.provide(
 *     GCP.stateEncryption({
 *       kmsKeyName: "projects/my-project/locations/europe-north1/keyRings/infra/cryptoKeys/state",
 *     }),
 *   ),
 * );
 * ```
 *
 * ### Encrypting another Cloud's State Store
 * **Example:** Cloudflare state, secrets encrypted with Cloud KMS
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as GCP from "@alchemy.run/gcp";
 * import * as Layer from "effect/Layer";
 *
 * const stateStore = Cloudflare.state().pipe(
 *   Layer.provide(GCP.stateEncryption({ location: "us-central1" })),
 * );
 * ```
 *
 * ### Turning Encryption Off
 * Decrypting needs the key, so turn encryption off with the layer still in
 * place: set `disable`, deploy every stage (each decrypts its secrets as it
 * loads), then remove the layer. A stage still encrypted fails to load
 * without the layer, and says so.
 *
 * **Example:** Decrypting a store's secrets
 * ```typescript
 * state: GCP.state().pipe(Layer.provide(GCP.stateEncryption({ disable: true }))),
 * ```
 *
 * @layer
 * @provides StateEncryption
 * @provides GCP.StateKmsKey
 * @product KMS
 */
export const stateEncryption = (options: StateEncryptionOptions = {}) =>
  Layer.effect(
    StateEncryption,
    Effect.gen(function* () {
      const key = yield* StateKmsKey;
      // Captured under `withoutSdkDebugLogs`: KMS bodies hold data keys.
      const context = yield* Effect.context<KmsDeps>();
      const run = <A, E extends { readonly _tag?: string; readonly message?: string }>(
        effect: Effect.Effect<A, E, KmsDeps>,
      ) => effect.pipe(Effect.provideContext(context), Effect.mapError(toError));
      const keyring = kmsKeyring(key.name, run);
      return options.disable === true ? { ...keyring, decryptOnly: true } : keyring;
    }).pipe(withoutSdkDebugLogs),
  ).pipe(Layer.provideMerge(stateKmsKey(options)), Layer.provide(stateEnvironment()));

const stateKmsKey = (options: StateEncryptionOptions) =>
  Layer.effect(
    StateKmsKey,
    Effect.gen(function* () {
      const context = yield* Effect.context<KmsDeps>();
      // The GCP store this layer is provided to, which names the key when
      // the options don't.
      const store: { name?: string } = {};
      const name = yield* Effect.suspend(() =>
        resolveStateKey({
          kmsKeyName: options.kmsKeyName,
          location: options.location,
          name: options.name ?? store.name,
          store: {
            backend: "gcp",
            label: "GCP state encryption",
            // `alchemy state bootstrap --backend gcp` knows nothing of this
            // layer; only the stack's own config creates its key.
            configured: true,
          },
        }),
      ).pipe(Effect.provideContext(context), Effect.mapError(toError), Effect.cached);
      const forStore = (storeName: string | undefined) =>
        Effect.sync(() => {
          store.name ??= storeName;
        });
      return { name, forStore };
    }).pipe(withoutSdkDebugLogs),
  );
