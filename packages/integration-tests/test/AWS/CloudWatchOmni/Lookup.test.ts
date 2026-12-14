import * as AWS from "@alchemy.run/aws";
import { Lookup } from "@alchemy.run/aws/CloudWatchOmni";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudwatch from "@distilled.cloud/aws/cloudwatch";
import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:cloudwatchomni", "live"];

const csv = (...rows: string[]) => ["service,team", ...rows].join("\n");

// Operations take the table's id, the last segment of its ARN.
const idOf = (lookupArn: string) => lookupArn.slice(lookupArn.lastIndexOf("/") + 1);

const readRows = (lookupArn: string) =>
  omni.getLookupData({ identifier: idOf(lookupArn) }).pipe(
    Effect.map((data) => (Redacted.isRedacted(data.rows) ? Redacted.value(data.rows) : data.rows)),
    Effect.map((rows) => rows.replaceAll("\r\n", "\n").trimEnd()),
  );

const readTags = (lookupArn: string) =>
  cloudwatch
    .listTagsForResource({ ResourceARN: lookupArn })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

const assertLookupGone = (lookupArn: string) =>
  omni.getLookup({ identifier: idOf(lookupArn) }).pipe(
    Effect.flatMap((r) => Effect.fail(new Error(`lookup '${r.name}' still exists`))),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({ schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]) }),
  );

test.provider(
  "create, update in place, replace on rename, destroy lookup table",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // CREATE — engine-generated deterministic name.
      const { lookup } = yield* stack.deploy(
        Effect.gen(function* () {
          const lookup = yield* Lookup("Owners", {
            description: "alchemy cloudwatch omni test lookup",
            body: Redacted.make(csv("checkout,payments", "search,discovery")),
            tags: { fixture: "cloudwatch-omni-lookup" },
          });
          return { lookup };
        }),
      );

      expect(lookup.lookupArn).toContain(":lookup/");
      expect(lookup.columns).toEqual(["service", "team"]);
      expect(lookup.rowCount).toBe(2);

      // Out-of-band verification via distilled.
      const observed = yield* omni.getLookup({ identifier: idOf(lookup.lookupArn) });
      expect(observed.name).toBe(lookup.lookupName);
      expect(observed.description).toBe("alchemy cloudwatch omni test lookup");
      expect(yield* readRows(lookup.lookupArn)).toBe(csv("checkout,payments", "search,discovery"));
      const observedTags = yield* readTags(lookup.lookupArn);
      expect(observedTags.fixture).toBe("cloudwatch-omni-lookup");
      expect(observedTags["alchemy::id"]).toBe("Owners");

      // UPDATE IN PLACE — new content, description and tag.
      const { lookup: updated } = yield* stack.deploy(
        Effect.gen(function* () {
          const lookup = yield* Lookup("Owners", {
            description: "alchemy cloudwatch omni test lookup (updated)",
            body: Redacted.make(csv("checkout,payments", "search,discovery", "billing,payments")),
            tags: { fixture: "cloudwatch-omni-lookup", updated: "true" },
          });
          return { lookup };
        }),
      );

      expect(updated.lookupArn).toBe(lookup.lookupArn);
      expect(updated.rowCount).toBe(3);
      const observedUpdated = yield* omni.getLookup({ identifier: idOf(updated.lookupArn) });
      expect(observedUpdated.description).toBe("alchemy cloudwatch omni test lookup (updated)");
      expect(yield* readRows(updated.lookupArn)).toBe(
        csv("checkout,payments", "search,discovery", "billing,payments"),
      );
      expect((yield* readTags(updated.lookupArn)).updated).toBe("true");

      // An unchanged redeploy plans no update.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const lookup = yield* Lookup("Owners", {
            description: "alchemy cloudwatch omni test lookup (updated)",
            body: Redacted.make(csv("checkout,payments", "search,discovery", "billing,payments")),
            tags: { fixture: "cloudwatch-omni-lookup", updated: "true" },
          });
          return { lookup };
        }),
      );
      expect(plan.resources.Owners?.action).toBe("noop");

      // REPLACE — an explicit name change replaces the table (no rename API).
      const replacedName = `alchemy_omni_lookup_${stack.stage.toLowerCase().replaceAll(/[^a-z0-9]/g, "_")}`;
      const { lookup: replaced } = yield* stack.deploy(
        Effect.gen(function* () {
          const lookup = yield* Lookup("Owners", {
            lookupName: replacedName,
            body: Redacted.make(csv("checkout,payments")),
            tags: { fixture: "cloudwatch-omni-lookup" },
          });
          return { lookup };
        }),
      );

      expect(replaced.lookupName).toBe(replacedName);
      expect(replaced.lookupArn).not.toBe(lookup.lookupArn);
      yield* assertLookupGone(lookup.lookupArn);

      // DESTROY — and verify the table is gone out-of-band.
      yield* stack.destroy();
      yield* assertLookupGone(replaced.lookupArn);
    }),
  { tags, timeout: 120_000 },
);
