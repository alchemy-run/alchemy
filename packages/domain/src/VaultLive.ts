import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { DestroyedKey, KeyStore } from "./KeyStore.ts";
import {
  fromBase64,
  importAes,
  KeyWrap,
  VaultCrypto,
  VaultCryptoLive,
  type WrappedKey,
} from "./KeyWrap.ts";
import { AES, SubjectShredded, Vault, vaultOver } from "./Vault.ts";
import { VaultError } from "./VaultError.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A subject's key store and key wrap, as the Vault calls them inside the model's runtime. */
interface Keys {
  readonly get: (subject: string) => Effect.Effect<Option.Option<string>, VaultError>;
  readonly create: (subject: string, key: string) => Effect.Effect<string, VaultError>;
  readonly destroy: (subject: string) => Effect.Effect<void, VaultError>;
  readonly delete: (subject: string) => Effect.Effect<void, VaultError>;
  readonly make: (subject: string) => Effect.Effect<WrappedKey, VaultError>;
  readonly unwrap: (subject: string, wrapped: string) => Effect.Effect<string, VaultError>;
}

/**
 * A Vault that encrypts with AES-256-GCM under one key per subject. A
 * {@link KeyWrap} makes each key and a {@link KeyStore} keeps it. A box is
 * bound to its subject: under another subject, or under a key the subject
 * got after being shredded for reuse, it does not open. A shredded subject
 * keeps a record in the store in place of its key, so no key is made for
 * it again.
 *
 * ### Giving a model a Vault
 * **Example:** Keys on the model's own host, wrapped under a root key
 * ```typescript
 * export const BankLive = Bank.layer(BankHandlers).pipe(
 *   Layer.provide(Domain.VaultLive),
 *   Layer.provide(Domain.HostKeyStore),
 *   Layer.provide(Domain.RootKeyWrap(Config.Redacted("VAULT_ROOT_KEY"))),
 *   Layer.provide(Platform),
 * );
 * ```
 *
 * @layer
 * @provides Domain.Vault
 */
export const VaultLive: Layer.Layer<Vault, never, KeyStore | KeyWrap> = Layer.effect(
  Vault,
  Effect.gen(function* () {
    const { receiptMac, encryptFor, decryptFor } = yield* VaultCrypto;
    // The model runs inside its runtime, which provides RuntimeContext to both.
    const keys = { ...(yield* KeyStore), ...(yield* KeyWrap) } as unknown as Keys;
    /** What a subject has: no key, a key, or the record that it was shredded. */
    type Held =
      | { readonly _tag: "None" }
      | { readonly _tag: "Shredded" }
      | { readonly _tag: "Key"; readonly key: string };
    const held = Effect.fn(function* (subject: string, stored: string) {
      if (stored === DestroyedKey) return { _tag: "Shredded" } satisfies Held as Held;
      return { _tag: "Key", key: yield* keys.unwrap(subject, stored) } satisfies Held as Held;
    });
    const keyOf = Effect.fn(function* (subject: string) {
      const stored = yield* keys.get(subject);
      if (Option.isNone(stored)) return { _tag: "None" } satisfies Held as Held;
      return yield* held(subject, stored.value);
    });
    const keyFor = Effect.fn(function* (subject: string) {
      const existing = yield* keyOf(subject);
      if (existing._tag === "Shredded") return yield* SubjectShredded.make({ subject });
      if (existing._tag === "Key") return existing.key;
      const made = yield* keys.make(subject);
      // Another caller may have stored a key first, or shredded the subject:
      // seal under what the subject has.
      const stored = yield* keys.create(subject, made.wrapped);
      if (stored === made.wrapped) return made.key;
      const theirs = yield* held(subject, stored);
      if (theirs._tag !== "Key") return yield* SubjectShredded.make({ subject });
      return theirs.key;
    });
    return vaultOver({
      mac: Effect.fn(function* (subject, message) {
        return yield* receiptMac(subject, yield* keyFor(subject), message);
      }),
      seal: Effect.fn(function* (subject, plain) {
        const key = yield* importAes(subject, fromBase64(yield* keyFor(subject)));
        return AES + (yield* encryptFor(subject, key, encoder.encode(plain)));
      }),
      open: Effect.fn(function* (subject, box) {
        const [version, iv, sealed] = box.split(".");
        if (`${version}.` !== AES || iv === undefined || sealed === undefined) {
          return yield* VaultError.make({
            subject,
            reason: "the box was not sealed by this vault",
          });
        }
        const key = yield* keyOf(subject);
        if (key._tag !== "Key") return Option.none();
        // A box that does not open with the subject's key was sealed under one
        // that is gone: the subject was shredded for reuse, and has a new key since.
        const plain = yield* decryptFor(
          subject,
          yield* importAes(subject, fromBase64(key.key)),
          iv,
          sealed,
        );
        return Option.map(plain, (bytes) => decoder.decode(bytes));
      }),
      shred: (subject, options) =>
        options?.reuse === true ? keys.delete(subject) : keys.destroy(subject),
    });
  }),
).pipe(Layer.provide(VaultCryptoLive));
