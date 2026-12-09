/**
 * FNV-1a: a short, stable, non-cryptographic hash for deriving names and ids
 * that must come out the same on every host, with no crypto API.
 *
 * A string is hashed over its UTF-16 code units; bytes and number lists are
 * hashed as given (pass `TextEncoder` output for UTF-8). Don't change what a
 * caller feeds in: the hashes end up in physical names and stored ids, and a
 * different hash replaces the resource or loses the id.
 */

type Input = string | ArrayLike<number>;

const unitAt = (input: Input, index: number): number =>
  typeof input === "string" ? input.charCodeAt(index) : input[index]!;

/** 32-bit FNV-1a, as an unsigned integer. */
export const fnv1a32 = (input: Input, seed = 0x811c9dc5): number => {
  let hash = seed;
  for (let i = 0; i < input.length; i++) {
    hash ^= unitAt(input, i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/** 32-bit FNV-1a, as 8 lowercase hex digits. */
export const fnv1a32Hex = (input: Input, seed?: number): string =>
  fnv1a32(input, seed).toString(16).padStart(8, "0");

/** 64-bit FNV-1a, as an unsigned bigint. */
export const fnv1a64 = (input: Input): bigint => {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(unitAt(input, i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
};

/** 64-bit FNV-1a, as 16 lowercase hex digits. */
export const fnv1a64Hex = (input: Input): string => fnv1a64(input).toString(16).padStart(16, "0");
