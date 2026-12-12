import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { VaultError } from "./VaultError.ts";

/**
 * Where a Vault keeps one key per subject, as the text {@link KeyWrap} made
 * of it. Its methods may need the runtime they run in (`RuntimeContext`), as
 * a database binding does.
 *
 * A shredded subject keeps a record in place of its key, so no key is made
 * for it again. A backup restored over the store brings shredded keys back:
 * keep it somewhere whose backups you control, apart from the model's own.
 *
 * ### Writing a key store
 * **Example:** Keys in a table of your own
 * ```typescript
 * export const MyKeyStore = Layer.effect(
 *   Domain.KeyStore,
 *   Effect.gen(function* () {
 *     const table = yield* Keys;
 *     return {
 *       get: (subject) => table.find(subject),
 *       // The first key stored for a subject wins: return the one it has now.
 *       create: (subject, key) => table.insertIfAbsent(subject, key),
 *       // Whatever the subject has is replaced, and `create` never replaces this.
 *       destroy: (subject) => table.put(subject, Domain.DestroyedKey),
 *       delete: (subject) => table.remove(subject),
 *     };
 *   }),
 * );
 * ```
 */
export class KeyStore extends Context.Service<
  KeyStore,
  {
    /** What is stored for the subject: its key, or {@link DestroyedKey} once it is destroyed. */
    readonly get: (
      subject: string,
    ) => Effect.Effect<Option.Option<string>, VaultError, RuntimeContext>;
    /**
     * Store `key` for a subject that has nothing stored, and return what
     * the subject now has: `key`, the one another caller stored first, or
     * {@link DestroyedKey}.
     */
    readonly create: (
      subject: string,
      key: string,
    ) => Effect.Effect<string, VaultError, RuntimeContext>;
    /**
     * Store {@link DestroyedKey} for the subject in place of its key,
     * whether or not it has one. The key is gone for good, and `create`
     * stores no other for the subject.
     */
    readonly destroy: (subject: string) => Effect.Effect<void, VaultError, RuntimeContext>;
    /**
     * Remove what is stored for the subject, its key or the record that it
     * was destroyed, so `create` stores a new key for it. Removing what is
     * not there is not an error.
     */
    readonly delete: (subject: string) => Effect.Effect<void, VaultError, RuntimeContext>;
  }
>()("alchemy/Domain/KeyStore") {}

/** What a {@link KeyStore} keeps for a destroyed subject, in place of a key. No wrapped key is this text. */
export const DestroyedKey = "destroyed";

/** A key store over a map. @internal */
export const memoryKeys = (): KeyStore["Service"] => {
  const keys = new Map<string, string>();
  return {
    get: (subject) => Effect.sync(() => Option.fromNullishOr(keys.get(subject))),
    create: (subject, key) =>
      Effect.sync(() => {
        const existing = keys.get(subject);
        if (existing !== undefined) return existing;
        keys.set(subject, key);
        return key;
      }),
    destroy: (subject) => Effect.sync(() => void keys.set(subject, DestroyedKey)),
    delete: (subject) => Effect.sync(() => void keys.delete(subject)),
  };
};
