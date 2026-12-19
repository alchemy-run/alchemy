import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyDnsExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    // bunny.net takes a zone for any domain no other account has added. The
    // example makes one up from the stage: replace it with a domain you own,
    // and delegate that domain to `zone.nameservers` at your registrar.
    const stage = yield* Alchemy.Stage;
    const domain = `${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-alchemy-bunny-example.dev`;

    const zone = yield* Bunny.DNS.Zone("Zone", { domain });

    const www = yield* Bunny.DNS.Record("Www", {
      zoneId: zone.zoneId,
      type: "A",
      name: "www",
      value: "203.0.113.10",
      ttl: 300,
    });

    const spf = yield* Bunny.DNS.Record("Spf", {
      zoneId: zone.zoneId,
      type: "TXT",
      value: "v=spf1 -all",
      comment: "this domain sends no mail",
    });

    // `cdn.<domain>` answers with the pull zone's nearest edge servers.
    const cdn = yield* Bunny.CDN.PullZone("Cdn", { originUrl: "https://example.com" });
    const alias = yield* Bunny.DNS.Record("CdnAlias", {
      zoneId: zone.zoneId,
      type: "PullZone",
      name: "cdn",
      pullZoneId: cdn.pullZoneId,
    });

    return {
      domain: zone.domain,
      zoneId: zone.zoneId,
      nameservers: zone.nameservers,
      pullZoneId: cdn.pullZoneId,
      records: { www: www.recordId, spf: spf.recordId, cdn: alias.recordId },
    };
  }),
);
