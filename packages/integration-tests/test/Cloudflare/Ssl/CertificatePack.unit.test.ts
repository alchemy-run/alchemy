import { matchesCertificatePackOrder } from "@alchemy.run/cloudflare/Ssl/CertificatePack";
import { describe, expect, test } from "@alchemy.run/test";

describe(
  "Cloudflare CertificatePack order matching",
  { tags: ["unit", "provider:cloudflare", "provider:cloudflare:ssl", "local"] },
  () => {
    const basePack = {
      type: "advanced",
      status: "active",
      hosts: ["example.com", "api.example.com"],
      certificateAuthority: "google",
      validityDays: 90,
    } as const;

    test("matches an advanced pack with the same hosts, CA, and validity regardless of host order", () => {
      expect(
        matchesCertificatePackOrder(basePack, {
          hosts: ["api.example.com", "example.com"],
          certificateAuthority: "google",
          validityDays: 90,
        }),
      ).toBe(true);
    });

    test("does not match a live pack with a different certificateAuthority", () => {
      expect(
        matchesCertificatePackOrder(basePack, {
          hosts: ["example.com", "api.example.com"],
          certificateAuthority: "ssl_com",
          validityDays: 90,
        }),
      ).toBe(false);
      expect(
        matchesCertificatePackOrder(basePack, {
          hosts: ["example.com", "api.example.com"],
          certificateAuthority: "lets_encrypt",
          validityDays: 90,
        }),
      ).toBe(false);
    });

    test("does not match a live pack with a different validityDays", () => {
      expect(
        matchesCertificatePackOrder(basePack, {
          hosts: ["example.com", "api.example.com"],
          certificateAuthority: "google",
          validityDays: 30,
        }),
      ).toBe(false);
    });

    test("ignores deleted, pending_deletion, and non-advanced packs", () => {
      const order = {
        hosts: ["example.com", "api.example.com"],
        certificateAuthority: "google" as const,
        validityDays: 90 as const,
      };
      expect(matchesCertificatePackOrder({ ...basePack, status: "deleted" }, order)).toBe(false);
      expect(matchesCertificatePackOrder({ ...basePack, status: "pending_deletion" }, order)).toBe(
        false,
      );
      expect(matchesCertificatePackOrder({ ...basePack, type: "universal" }, order)).toBe(false);
    });
  },
);
