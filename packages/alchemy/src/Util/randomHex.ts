import * as Hex from "effect/encoding/Hex";

/**
 * `byteLength` cryptographically random bytes, as lowercase hex
 * (`2 * byteLength` characters). Not Effect's `Hex.random`, which draws from
 * `Math.random()` and is not secure.
 */
export const randomHex = (byteLength: number): string =>
  Hex.encode(crypto.getRandomValues(new Uint8Array(byteLength)));
