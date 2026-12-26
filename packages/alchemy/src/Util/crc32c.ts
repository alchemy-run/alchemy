/** The CRC-32C (Castagnoli) lookup table, reflected polynomial `0x82f63b78`. */
const TABLE = /*@__PURE__*/ (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? (value >>> 1) ^ 0x82f63b78 : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/**
 * The CRC-32C (Castagnoli) checksum of `input`, as an unsigned 32-bit
 * integer. A string is checksummed as UTF-8. Google Cloud's APIs (Cloud KMS,
 * Cloud Storage) use it to check that a payload arrived intact.
 *
 * Effect's own `effect/encoding/Crc32c` replaces this once it is released
 * (https://github.com/alchemy-run/alchemy/issues/4575).
 */
export const crc32c = (input: Uint8Array | string): number => {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) {
    crc = TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};
