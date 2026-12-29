import * as AWS from "@alchemy.run/aws";
import { SseConnect } from "@alchemy.run/aws/NetworkManager";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as networkmanager from "@distilled.cloud/aws/networkmanager";
import * as ssm from "@distilled.cloud/aws/ssm";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { expectAllMissing } from "../lookup.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:networkmanager", "live"];

// An account has one SSE connect per SSE provider, so every test that creates
// one for this provider takes the same lock.
const vendor = "CISCO";
const exclusive = "aws:networkmanager:sse-connect:cisco";

class SseConnectStillExists extends Data.TaggedError("SseConnectStillExists")<{
  readonly state: string | undefined;
}> {}

// A deleted SSE connect lingers in `DELETING`/`DELETED` before GetSseConnect
// stops returning it.
const assertGone = (sseConnectId: string) =>
  networkmanager.getSseConnect({ SseConnectId: sseConnectId }).pipe(
    Effect.flatMap((r) =>
      r.SseConnect === undefined ||
      r.SseConnect.State === "DELETING" ||
      r.SseConnect.State === "DELETED"
        ? Effect.void
        : Effect.fail(new SseConnectStillExists({ state: r.SseConnect.State })),
    ),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "SseConnectStillExists",
      schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
    }),
  );

const tagsOf = (live: networkmanager.SseConnect | undefined) =>
  Object.fromEntries((live?.Tags ?? []).map((tag) => [tag.Key, tag.Value]));

const regionsOf = (live: networkmanager.SseConnect | undefined) =>
  (live?.SseRegions ?? []).map((region) => region.RegionName).sort();

// The API is live for every account: the provider's Regions are listed, and a
// dry-run create passes validation without creating (or billing) anything.
test.provider(
  "lists a provider's Regions and validates a create without creating one",
  () =>
    Effect.gen(function* () {
      const regions = yield* networkmanager.listSSERegions.items({ SseVendor: vendor }).pipe(
        Stream.runCollect,
        Effect.map((chunk) => Array.from(chunk)),
      );
      expect(regions).toContain("us-east-1");
      expect(regions).toContain("us-west-2");

      const unknownVendor = yield* networkmanager
        .listSSERegions({ SseVendor: "not-an-sse-vendor" })
        .pipe(Effect.result);
      expect(Result.isFailure(unknownVendor) && unknownVendor.failure._tag).toBe(
        "ValidationException",
      );

      const dryRun = yield* networkmanager
        .createSseConnect({
          SseVendor: vendor,
          SseRegions: ["us-east-1", "us-west-2"],
          DryRun: true,
        })
        .pipe(Effect.result);
      expect(Result.isFailure(dryRun) && dryRun.failure._tag).toBe("DryRunOperation");

      // An SSE connect needs at least two Regions.
      const oneRegion = yield* networkmanager
        .createSseConnect({ SseVendor: vendor, SseRegions: ["us-east-1"], DryRun: true })
        .pipe(Effect.result);
      expect(Result.isFailure(oneRegion) && oneRegion.failure._tag).toBe("ValidationException");
    }),
  { tags, timeout: 60_000 },
);

test.provider(
  "a lookup of a missing SSE connect fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* expectAllMissing(stack, {
        "missing-sse-connect": SseConnect.lookup({
          sseConnectId: "sse-connect-0123456789abcdef0",
        }).sseConnectArn,
      });
    }),
  { tags, timeout: 120_000 },
);

// An SSE connect only leaves `CREATING` once its SSE provider account is
// linked, which needs a subscription with the provider. Until then AWS also
// refuses to delete it ("is in state pending and cannot be deleted"), so the
// lifecycle runs only in an account that has a Cisco subscription to link.
test.provider.skipIf(!process.env.AWS_TEST_SSE_CONNECT)(
  "create, update description, Regions and tags, look up, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const sse = yield* SseConnect("Egress", {
            sseVendor: vendor,
            sseRegions: ["us-east-1", "us-west-2"],
            sseLicenseModel: "BRING_YOUR_OWN_LICENSE",
            description: "alchemy test",
            tags: { env: "test" },
          });
          return { sse };
        }),
      );
      expect(first.sse.sseConnectId).toMatch(/^sse-connect-/);
      expect(first.sse.sseConnectArn).toContain(first.sse.sseConnectId);
      expect(first.sse.state).toBe("AVAILABLE");
      expect([...first.sse.sseRegions].sort()).toEqual(["us-east-1", "us-west-2"]);

      // Out-of-band: it exists with the description, Regions and tags.
      const created = yield* networkmanager.getSseConnect({
        SseConnectId: first.sse.sseConnectId,
      });
      expect(created.SseConnect?.SseVendor?.toUpperCase()).toBe(vendor);
      expect(created.SseConnect?.Description).toBe("alchemy test");
      expect(regionsOf(created.SseConnect)).toEqual(["us-east-1", "us-west-2"]);
      expect(tagsOf(created.SseConnect).env).toBe("test");
      expect(
        Object.keys(tagsOf(created.SseConnect)).some((key) => key.startsWith("alchemy:")),
      ).toBe(true);

      // Another stack finds it by provider.
      const lookedUp = yield* stack.deploy(
        Effect.gen(function* () {
          const sse = yield* SseConnect("Egress", {
            sseVendor: vendor,
            sseRegions: ["us-east-1", "us-west-2"],
            sseLicenseModel: "BRING_YOUR_OWN_LICENSE",
            description: "alchemy test",
            tags: { env: "test" },
          });
          const found = yield* AWS.SSM.Parameter("found-sse-connect", {
            value: Redacted.make(SseConnect.lookup({ sseVendor: "cisco" }).sseConnectId),
          });
          return { sse, found };
        }),
      );
      const parameter = yield* ssm.getParameter({ Name: lookedUp.found.parameterName });
      expect(parameter.Parameter?.Value).toBe(first.sse.sseConnectId);

      // Description, Regions and tags update in place.
      const updatedProgram = Effect.gen(function* () {
        const sse = yield* SseConnect("Egress", {
          sseVendor: vendor,
          sseRegions: ["us-east-1", "us-east-2"],
          sseLicenseModel: "BRING_YOUR_OWN_LICENSE",
          description: "alchemy test, updated",
          tags: { env: "prod", team: "network" },
        });
        return { sse };
      });
      const second = yield* stack.deploy(updatedProgram);
      expect(second.sse.sseConnectId).toBe(first.sse.sseConnectId);
      const updated = yield* networkmanager.getSseConnect({
        SseConnectId: first.sse.sseConnectId,
      });
      expect(updated.SseConnect?.Description).toBe("alchemy test, updated");
      expect(regionsOf(updated.SseConnect)).toEqual(["us-east-1", "us-east-2"]);
      expect(tagsOf(updated.SseConnect).env).toBe("prod");
      expect(tagsOf(updated.SseConnect).team).toBe("network");

      // Unchanged props plan no update.
      const plan = yield* stack.plan(updatedProgram);
      expect(plan.resources.Egress?.action).toBe("noop");

      yield* stack.destroy();
      yield* assertGone(first.sse.sseConnectId);
    }),
  { tags, timeout: 900_000, exclusive },
);
