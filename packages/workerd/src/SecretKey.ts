import type { RuntimeContext } from "alchemy/RuntimeContext";
import { base64ToBytes } from "alchemy/Util/base64";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Worker, WorkerEnvironment } from "./Worker.ts";

export type SecretKeyUsage =
  | "encrypt"
  | "decrypt"
  | "sign"
  | "verify"
  | "deriveKey"
  | "deriveBits"
  | "wrapKey"
  | "unwrapKey";

export interface SecretKeyAlgorithm {
  /** WebCrypto algorithm name, e.g. `"HMAC"`, `"AES-GCM"`, `"RSA-PSS"`. */
  readonly name: string;
  /** Algorithm-specific parameters (`hash`, `length`, `namedCurve`, …). */
  readonly [param: string]: unknown;
}

/** Key material in JSON Web Key format, e.g. `{ kty: "oct", k: "<base64url>", alg: "HS256" }`. */
export interface SecretKeyJwk {
  /** JWK key type, e.g. `"oct"`, `"RSA"`, `"EC"`. */
  readonly kty: string;
  /** Remaining JWK members (`k`, `n`, `e`, `crv`, `alg`, …). */
  readonly [member: string]: unknown;
}

export type SecretKeyProps = {
  /** What WebCrypto's `importKey` is told the key is, e.g. `{ name: "HMAC", hash: "SHA-256" }`. */
  algorithm: SecretKeyAlgorithm;
  /** What the key may be used for (`"sign"`, `"verify"`, `"encrypt"`, …). */
  usages: ReadonlyArray<SecretKeyUsage>;
} & (
  | {
      /** The format of the key material: raw bytes, or DER for `pkcs8` and `spki`. */
      format: "raw" | "pkcs8" | "spki";
      /** The key material, base64-encoded. */
      keyBase64: string | Redacted.Redacted<string>;
      keyJwk?: never;
    }
  | {
      /** The key material is a JSON Web Key. */
      format: "jwk";
      /** The key material, as a JSON Web Key. */
      keyJwk: SecretKeyJwk | Redacted.Redacted<SecretKeyJwk>;
      keyBase64?: never;
    }
);

/** The key, imported once for each isolate. Yield it in a handler. */
export type SecretKeyAccessor = Effect.Effect<CryptoKey, never, RuntimeContext>;

interface Payload {
  readonly format: "raw" | "pkcs8" | "spki" | "jwk";
  readonly algorithm: SecretKeyAlgorithm;
  readonly usages: ReadonlyArray<SecretKeyUsage>;
  readonly keyBase64?: string | undefined;
  readonly keyJwk?: SecretKeyJwk | undefined;
}

const unwrap = <T>(value: T | Redacted.Redacted<T> | undefined): T | undefined =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

const importKey = (payload: Payload) =>
  payload.format === "jwk"
    ? crypto.subtle.importKey(
        "jwk",
        payload.keyJwk as JsonWebKey,
        payload.algorithm as never,
        false,
        payload.usages as never,
      )
    : crypto.subtle.importKey(
        payload.format,
        base64ToBytes(payload.keyBase64 ?? ""),
        payload.algorithm as never,
        false,
        payload.usages as never,
      );

/**
 * A WebCrypto key a Worker signs, verifies, encrypts or decrypts with,
 * without its code ever holding the key material: the key is imported as
 * not extractable.
 *
 * The material is a secret of the pool: its nodes read it from their
 * environment when they start, and it is never written to the node image.
 *
 * ### Signing with a key
 * **Example:** An HMAC key a Worker signs with
 * ```typescript
 * const signing = yield* Workerd.SecretKey("SIGNING_KEY", {
 *   format: "raw",
 *   algorithm: { name: "HMAC", hash: "SHA-256" },
 *   usages: ["sign", "verify"],
 *   keyBase64: Config.Redacted("SIGNING_KEY"),
 * });
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     const key = yield* signing;
 *     const signature = yield* Effect.promise(() =>
 *       crypto.subtle.sign("HMAC", key, new TextEncoder().encode("hello")),
 *     );
 *     return HttpServerResponse.text(Buffer.from(signature).toString("base64"));
 *   }),
 * };
 * ```
 *
 * @binding
 */
export const SecretKey = Effect.fn("Workerd.SecretKey")(function* (
  name: string,
  props: SecretKeyProps,
) {
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const payload: Payload = {
      format: props.format,
      algorithm: props.algorithm,
      usages: [...props.usages],
      keyBase64: unwrap(props.keyBase64),
      keyJwk: unwrap(props.keyJwk),
    };
    // A secret: the nodes read it from their environment as they start.
    yield* (yield* Worker).bind`${name}`({
      env: { [name]: Redacted.make(JSON.stringify(payload)) },
    });
  }
  const env = yield* WorkerEnvironment;
  // Imported on first use, then kept: a CryptoKey holds no I/O.
  let imported: CryptoKey | undefined;
  return Effect.suspend(() =>
    imported !== undefined
      ? Effect.succeed(imported)
      : Effect.promise(() =>
          importKey(JSON.parse((env as Record<string, string>)[name]!) as Payload),
        ).pipe(
          Effect.tap((key) =>
            Effect.sync(() => {
              imported = key;
            }),
          ),
        ),
  ) as SecretKeyAccessor;
});
