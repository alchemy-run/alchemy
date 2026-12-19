import { expect } from "bun:test";
import { Resolver } from "node:dns/promises";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as core from "@distilled.cloud/bunny/core";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// Out-of-band calls to the bunny.net API use the credentials the deploy uses.
const BunnyApi = Layer.mergeAll(Bunny.BunnyAuth, Bunny.fromAuthProvider(), FetchHttpClient.layer);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs === undefined) return;
    const status = yield* core.getDnsZone({ id: outputs.zoneId }).pipe(
      Effect.as("found"),
      Effect.catchTag("DnsZoneNotFound", () => Effect.succeed("gone")),
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (status) => status === "gone",
        times: 10,
      }),
      Effect.provide(BunnyApi),
    );
    expect(status).toBe("gone");
  }),
  { timeout: 300_000 },
);

test(
  "the zone holds the three records",
  Effect.gen(function* () {
    const { zoneId, domain, records, pullZoneId } = yield* stack;
    const zone = yield* core.getDnsZone({ id: zoneId }).pipe(Effect.provide(BunnyApi));
    expect(zone.Domain).toBe(domain);

    const record = (id: number) => zone.Records?.find((record) => record.Id === id);
    expect(record(records.www)).toMatchObject({ Name: "www", Value: "203.0.113.10", Ttl: 300 });
    expect(record(records.spf)).toMatchObject({ Name: "", Value: "v=spf1 -all" });
    expect(record(records.cdn)).toMatchObject({ Name: "cdn", LinkName: String(pullZoneId) });
  }),
  { timeout: 60_000 },
);

test(
  "bunny.net's nameservers answer for the zone",
  Effect.gen(function* () {
    const { domain, nameservers } = yield* stack;

    // The made-up domain is not delegated, so ask the zone's nameserver itself.
    const answer = yield* Effect.tryPromise(async () => {
      const [address] = await new Resolver().resolve4(nameservers[0]!);
      const resolver = new Resolver();
      resolver.setServers([address!]);
      return {
        www: await resolver.resolve4(`www.${domain}`),
        txt: (await resolver.resolveTxt(domain)).map((chunks) => chunks.join("")),
        cdn: await resolver.resolve4(`cdn.${domain}`),
      };
    }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));

    expect(answer.www).toEqual(["203.0.113.10"]);
    expect(answer.txt).toContain("v=spf1 -all");
    // The pull zone record answers with edge server addresses.
    expect(answer.cdn.length).toBeGreaterThan(0);
  }),
  { timeout: 120_000 },
);
