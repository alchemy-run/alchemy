import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";

// Compile only. Each composite accepts both a zone created by this stack
// and the literal ID of an existing zone.
export const websites = Effect.gen(function* () {
  const zone = yield* AWS.Route53.HostedZone("Zone", { name: "example.com" });
  for (const hostedZoneId of [zone.hostedZoneId, "Z1234567890"]) {
    const domain = { name: "app.example.com", hostedZoneId };
    yield* AWS.Website.Router("Router", { domain });
    yield* AWS.Website.StaticSite("Static", { path: "./site", domain });
    yield* AWS.Website.SsrSite("Ssr", {
      server: { type: "url", url: "https://origin.example.com" },
      domain,
    });
  }
});
