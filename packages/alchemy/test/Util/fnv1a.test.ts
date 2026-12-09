import { describe, expect, it } from "@alchemy.run/test";
import { fnv1a32, fnv1a32Hex, fnv1a64, fnv1a64Hex } from "@/Util/fnv1a.ts";

// FNV-1a ends up in physical names and stored ids across providers, so its
// output must never change: these are the published test vectors.
describe("fnv1a", { tags: ["unit"] }, () => {
  it("matches the published 32-bit vectors", () => {
    expect(fnv1a32Hex("")).toBe("811c9dc5");
    expect(fnv1a32Hex("a")).toBe("e40c292c");
    expect(fnv1a32Hex("foobar")).toBe("bf9cf968");
    expect(fnv1a32("foobar")).toBe(0xbf9cf968);
  });

  it("matches the published 64-bit vectors", () => {
    expect(fnv1a64Hex("")).toBe("cbf29ce484222325");
    expect(fnv1a64Hex("a")).toBe("af63dc4c8601ec8c");
    expect(fnv1a64Hex("foobar")).toBe("85944171f73967e8");
    expect(fnv1a64("foobar")).toBe(0x85944171f73967e8n);
  });

  it("hashes a string's UTF-16 code units, and bytes as given", () => {
    expect(fnv1a32Hex("é")).toBe(fnv1a32Hex([0xe9]));
    expect(fnv1a64Hex(new TextEncoder().encode("é"))).toBe(fnv1a64Hex([0xc3, 0xa9]));
  });

  it("starts from another seed", () => {
    expect(fnv1a32Hex("foobar", 0x01000193)).not.toBe(fnv1a32Hex("foobar"));
  });
});
