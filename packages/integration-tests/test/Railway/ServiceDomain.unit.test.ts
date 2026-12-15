import { matchServiceDomainByHostname } from "@alchemy.run/railway/ServiceDomain";
import { describe, expect, it } from "@alchemy.run/test";

describe(
  "Railway service domain hostname matching",
  { tags: ["unit", "provider:railway", "provider:railway:service", "local"] },
  () => {
    const domains = [
      { id: "d1", domain: "api-production.up.railway.app" },
      { id: "d2", domain: "worker-production.up.railway.app" },
    ];

    it("matches an existing generated domain case-insensitively", () => {
      expect(matchServiceDomainByHostname(domains, "api-production.up.railway.app")).toEqual(
        domains[0],
      );
      expect(matchServiceDomainByHostname(domains, "  API-PRODUCTION.UP.RAILWAY.APP  ")).toEqual(
        domains[0],
      );
      expect(matchServiceDomainByHostname(domains, "worker-production.up.railway.app")).toEqual(
        domains[1],
      );
    });

    it("returns undefined for blank or missing hostnames", () => {
      expect(matchServiceDomainByHostname(domains, "")).toBeUndefined();
      expect(matchServiceDomainByHostname(domains, "   ")).toBeUndefined();
      expect(matchServiceDomainByHostname(domains, "other.up.railway.app")).toBeUndefined();
    });
  },
);
