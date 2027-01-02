import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "./Providers.ts";

/** State of an encryption key: `pre-activation` until its material is imported, then `active`. */
export type EncryptionKeyState = auth0.EncryptionKeyState;

export interface EncryptionKeyProps {
  /**
   * The kind of key. `customer-provided-root-key` is your own root key
   * (bring your own key): every tenant key is wrapped by it once it is
   * active. Changing it replaces the key.
   * @default "customer-provided-root-key"
   */
  type?: "customer-provided-root-key";
  /**
   * Your key material, wrapped with the key's `publicWrappingKey`
   * (`CKM_RSA_AES_KEY_WRAP`) and base64 encoded. Leave it out on the first
   * deploy: the key is created without material and its
   * `publicWrappingKey` is returned. Wrap your 256-bit AES key with it
   * (e.g. in your HSM or KMS), then deploy again with the result to import
   * it and activate the key. Changing it after the import replaces the key.
   */
  wrappedKey?: string | Redacted.Redacted<string>;
}

export interface EncryptionKeyAttributes {
  /** ID of the key. */
  kid: string;
  /** The kind of key. */
  type: string;
  /** `pre-activation` until its material is imported, then `active`. */
  state: EncryptionKeyState;
  /** ID of the key that wraps this one, if any. */
  parentKid: string | undefined;
  /**
   * The public RSA key (PEM) to wrap your key material with, while the key
   * waits for its material. `undefined` once the key is active.
   */
  publicWrappingKey: string | undefined;
  /** The algorithm to wrap your key material with (`CKM_RSA_AES_KEY_WRAP`). */
  wrappingAlgorithm: string | undefined;
}

export type EncryptionKey = Resource<
  "Auth0.EncryptionKey",
  EncryptionKeyProps,
  EncryptionKeyAttributes,
  never,
  Providers
>;

/**
 * A customer-provided root key (bring your own key, BYOK): the key at the
 * top of the tenant's encryption key hierarchy, whose material you hold.
 * Auth0 wraps the tenant's keys with it once it is active.
 *
 * Importing a key takes two deploys. The first creates the key without
 * material and returns `publicWrappingKey`. Wrap your 256-bit AES key with
 * it outside Auth0, then deploy again with `wrappedKey` to import the
 * material and activate the key. Destroying the stack deletes the key, and
 * Auth0 goes back to its own root key.
 *
 * Bringing your own key is an Enterprise feature (Highly Regulated
 * Identity), and it changes how every secret of the tenant is encrypted:
 * try it on a tenant you can afford to break. Alchemy never lists the
 * tenant's own keys, so `alchemy nuke` never deletes a key.
 *
 * @see https://auth0.com/docs/secure/highly-regulated-identity/customer-managed-keys
 *
 * ### Bringing your own root key
 * **Example:** Create the key, then import its material
 * ```typescript
 * // The first deploy runs without AUTH0_WRAPPED_ROOT_KEY and returns
 * // key.publicWrappingKey; the second imports the wrapped AES key (base64).
 * const wrappedKey = yield* Config.Redacted("AUTH0_WRAPPED_ROOT_KEY").pipe(
 *   Config.option,
 * );
 * const key = yield* Auth0.EncryptionKey("RootKey", {
 *   wrappedKey: Option.getOrUndefined(wrappedKey),
 * });
 * ```
 *
 * @resource
 * @product Security
 */
export const EncryptionKey = Resource<EncryptionKey>("Auth0.EncryptionKey");

const DEFAULT_TYPE = "customer-provided-root-key";

type ObservedKey =
  | auth0.GetEncryptionKeyResponseContent
  | auth0.CreateEncryptionKeyResponseContent
  | auth0.ImportEncryptionKeyResponseContent;

const reveal = (value: string | Redacted.Redacted<string> | undefined): string | undefined =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

const toAttrs = (
  key: ObservedKey,
  wrapping: { publicKey: string; algorithm: string } | undefined,
): EncryptionKeyAttributes => ({
  kid: key.kid,
  type: key.type,
  state: key.state,
  parentKid: key.parent_kid ?? undefined,
  publicWrappingKey: key.state === "pre-activation" ? wrapping?.publicKey : undefined,
  wrappingAlgorithm: key.state === "pre-activation" ? wrapping?.algorithm : undefined,
});

/** The key with this ID; `undefined` when missing. */
const getKey = (kid: string) =>
  auth0
    .getEncryptionKey({ kid })
    .pipe(
      Effect.catchTag("EncryptionKeyNotFound", () =>
        Effect.succeed(undefined as ObservedKey | undefined),
      ),
    );

/** The wrapping key stored in the attributes, if any. */
const wrappingOf = (
  attrs: EncryptionKeyAttributes,
): { publicKey: string; algorithm: string } | undefined =>
  attrs.publicWrappingKey !== undefined
    ? {
        publicKey: attrs.publicWrappingKey,
        algorithm: attrs.wrappingAlgorithm ?? "CKM_RSA_AES_KEY_WRAP",
      }
    : undefined;

export const EncryptionKeyProvider = () =>
  Provider.succeed(EncryptionKey, {
    stables: ["kid", "type"],
    // The tenant's own keys must never be listed, and a customer key is
    // only ever the stack's through its state: nuke skips keys entirely.
    nuke: { skip: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      if ((news.type ?? DEFAULT_TYPE) !== (olds.type ?? DEFAULT_TYPE)) {
        return { action: "replace" } as const;
      }
      // Key material is imported once: other material is another key.
      const before = reveal(olds.wrappedKey);
      const after = reveal(news.wrappedKey);
      if (before !== undefined && after !== before) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      // A customer key is the stack's only through the ID in its state.
      if (output === undefined) return undefined;
      const key = yield* getKey(output.kid);
      if (key === undefined) return undefined;
      return toAttrs(key, wrappingOf(output));
    }),

    // Never list keys: the tenant's own keys (environment root, tenant
    // master, tenant encryption) would otherwise reach nuke.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Observe: by the ID in state. A key has no name to find it by.
      let key: ObservedKey | undefined =
        output !== undefined ? yield* getKey(output.kid) : undefined;

      // Ensure: create the key without material.
      if (key === undefined) {
        key = yield* auth0.postEncryption({ type: news.type ?? DEFAULT_TYPE });
      }

      // Sync: a key waiting for material needs a wrapping key; with
      // `wrappedKey`, import the material.
      let wrapping =
        output !== undefined && output.kid === key.kid ? wrappingOf(output) : undefined;
      if (key.state === "pre-activation") {
        const wrappedKey = reveal(news.wrappedKey);
        if (wrappedKey !== undefined) {
          key = yield* auth0.postEncryptionKey({ kid: key.kid, wrapped_key: wrappedKey });
        } else if (wrapping === undefined) {
          const created = yield* auth0.postEncryptionWrappingKey({ kid: key.kid });
          wrapping = { publicKey: created.public_key, algorithm: created.algorithm };
        }
      }
      return toAttrs(key, wrapping);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 404 for a key that is already gone.
      yield* auth0
        .deleteEncryptionKey({ kid: output.kid })
        .pipe(Effect.catchTag("EncryptionKeyNotFound", () => Effect.void));
    }),
  });
