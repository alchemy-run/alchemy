import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/** A key could not sign a receipt, or check one. */
export class ReceiptKeyError extends Schema.TaggedError<ReceiptKeyError>()("ReceiptKeyError", {
  reason: Schema.String,
}) {
  override get message() {
    return `ReceiptKey: ${this.reason}`;
  }
}

/** What a receipt's signature covers: the stream a command wrote, and its version after it. */
export interface SignedWrite {
  readonly stream: string;
  readonly version: number;
}

/**
 * Signs the receipts an Api answers commands with, and checks the ones a
 * read passes back as `atLeast`. A caller that `validate` refuses waits only
 * for writes whose receipts this key signed: its own. Without a
 * `ReceiptKey`, receipts carry no signature, and a refused caller is refused
 * at once.
 *
 * Provide one Layer: {@link SecretReceiptKey} signs with a secret you
 * supply, and `KmsReceiptKey` in `@alchemy.run/domain/AWS` signs with an
 * AWS KMS key.
 */
export class ReceiptKey extends Context.Service<
  ReceiptKey,
  {
    /** The signature of a write the Api committed. */
    readonly sign: (write: SignedWrite) => Effect.Effect<string, ReceiptKeyError, RuntimeContext>;
    /** Whether `signature` is this key's signature of `write`. */
    readonly verify: (
      write: SignedWrite,
      signature: string,
    ) => Effect.Effect<boolean, ReceiptKeyError, RuntimeContext>;
  }
>()("alchemy/Domain/ReceiptKey") {}

const encoder = new TextEncoder();

/** The bytes a key signs for a write: the same write is the same bytes. @internal */
export const signedBytes = (write: SignedWrite): Uint8Array<ArrayBuffer> =>
  encoder.encode(JSON.stringify([write.stream, write.version]));

const failed = (reason: string) => () => ReceiptKeyError.make({ reason });

/**
 * Sign receipts with HMAC-SHA256 under a secret you supply: 32 random bytes
 * as text, not a password. Every process that serves the Api needs the same
 * secret, or a receipt one signs is unsigned to another.
 *
 * ### Signing receipts with a secret
 * **Example:** A secret from the environment
 * ```typescript
 * import * as Domain from "@alchemy.run/domain";
 * import * as Config from "effect/Config";
 *
 * export const Receipts = Domain.SecretReceiptKey(Config.Redacted("RECEIPT_KEY"));
 * ```
 *
 * **Example:** A secret made at deploy on Cloudflare
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as Domain from "@alchemy.run/domain";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * // Made on the first deploy and kept in the Stack's state; read in the Worker at runtime.
 * export const Receipts = Layer.unwrap(
 *   Effect.gen(function* () {
 *     const random = yield* Alchemy.Random("ReceiptKey");
 *     return Domain.SecretReceiptKey(yield* random.text);
 *   }),
 * );
 * ```
 *
 * @layer
 * @provides Domain.ReceiptKey
 */
export const SecretReceiptKey = <E = never>(
  secret:
    | Redacted.Redacted<string>
    | Config.Config<Redacted.Redacted<string>>
    | Effect.Effect<Redacted.Redacted<string>, E, RuntimeContext>,
): Layer.Layer<ReceiptKey> =>
  Layer.sync(ReceiptKey, () => {
    const read: Effect.Effect<
      Redacted.Redacted<string>,
      unknown,
      RuntimeContext
    > = Redacted.isRedacted(secret) ? Effect.succeed(secret) : secret;
    // Imported once per secret value: the same secret is the same key.
    const imported = new Map<string, CryptoKey>();
    const hmacKey = Effect.gen(function* () {
      const text = Redacted.value(
        yield* read.pipe(Effect.mapError(failed("the secret could not be read"))),
      );
      const known = imported.get(text);
      if (known !== undefined) return known;
      const key = yield* Effect.tryPromise({
        try: () =>
          crypto.subtle.importKey(
            "raw",
            encoder.encode(text),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign", "verify"],
          ),
        catch: failed("the secret is not an HMAC key"),
      });
      imported.set(text, key);
      return key;
    });
    return ReceiptKey.of({
      sign: Effect.fn(function* (write) {
        const key = yield* hmacKey;
        const signature = yield* Effect.tryPromise({
          try: () => crypto.subtle.sign("HMAC", key, signedBytes(write)),
          catch: failed("the receipt could not be signed"),
        });
        // URL-safe: a published HttpApi takes it as a query parameter.
        return Base64Url.encode(new Uint8Array(signature));
      }),
      verify: Effect.fn(function* (write, signature) {
        const key = yield* hmacKey;
        const bytes = Base64Url.decode(signature);
        // A signature that is not base64url is not this key's.
        if (Result.isFailure(bytes)) return false;
        const sig = new Uint8Array(bytes.success);
        return yield* Effect.tryPromise({
          try: () => crypto.subtle.verify("HMAC", key, sig, signedBytes(write)),
          catch: failed("the receipt could not be checked"),
        });
      }),
    });
  });
