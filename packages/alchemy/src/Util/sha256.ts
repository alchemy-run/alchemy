import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import { stableValue } from "./stable.ts";

type Input = ArrayBuffer | Uint8Array | string;

export const sha256 = (input: Input): Effect.Effect<string> =>
  Effect.flatMap(Digest.Digest, (digest) => digest.digestHex(Digest.sha256, toBytes(input))).pipe(
    Effect.provide(Digest.layerWebCrypto),
  );

export const sha256Object = (input: object) => sha256(JSON.stringify(stableValue(input)));

/**
 * Stable sha256 hex digest of a resolved Task input. Unlike
 * {@link sha256Object} this does not stabilize key ordering — it hashes the
 * raw `JSON.stringify(input ?? null)` so identical inputs map to identical
 * hashes for caching/equality checks.
 */
export const hashInput = (input: unknown): Effect.Effect<string> =>
  sha256(JSON.stringify(input ?? null));

const encoder = /*@__PURE__*/ new TextEncoder();

const toBytes = (input: Input): Uint8Array =>
  typeof input === "string"
    ? encoder.encode(input)
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : input;
