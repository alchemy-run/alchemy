import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";

const encoder = /*@__PURE__*/ new TextEncoder();

/**
 * MD5 hex digest of the given data, on Effect's MD5 (plain TypeScript, so it
 * runs in Workers too).
 */
export const md5 = (data: string | Uint8Array): Effect.Effect<string> =>
  Effect.flatMap(Digest.Digest, (digest) =>
    digest.digestHex(Digest.md5, typeof data === "string" ? encoder.encode(data) : data),
  ).pipe(Effect.provide(Digest.layerWebCrypto));
