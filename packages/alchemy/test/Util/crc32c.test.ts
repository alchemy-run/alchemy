import { describe, expect, test } from "@alchemy.run/test";
import { crc32c } from "@/Util/crc32c.ts";

// Check values from RFC 3720 (iSCSI) appendix B.4 and the CRC catalogue.
describe("crc32c", { tags: ["unit"] }, () => {
  test("the catalogue check value", () => {
    expect(crc32c("123456789")).toBe(0xe3069283);
  });

  test("an empty input", () => {
    expect(crc32c(new Uint8Array(0))).toBe(0);
    expect(crc32c("")).toBe(0);
  });

  test("32 bytes of zeros", () => {
    expect(crc32c(new Uint8Array(32))).toBe(0x8a9136aa);
  });

  test("32 bytes of ones", () => {
    expect(crc32c(new Uint8Array(32).fill(0xff))).toBe(0x62a8ab43);
  });

  test("32 incrementing bytes", () => {
    expect(crc32c(Uint8Array.from({ length: 32 }, (_, index) => index))).toBe(0x46dd794e);
  });

  test("32 decrementing bytes", () => {
    expect(crc32c(Uint8Array.from({ length: 32 }, (_, index) => 31 - index))).toBe(0x113fdb5c);
  });

  test("a string is checksummed as UTF-8", () => {
    expect(crc32c("héllo")).toBe(crc32c(new TextEncoder().encode("héllo")));
  });

  test("the result is unsigned", () => {
    expect(crc32c(new Uint8Array(32).fill(0xff))).toBeGreaterThan(0);
  });
});
