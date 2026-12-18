import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { metersGet } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:meter", "live"];

const apiCalls = {
  conjunction: "and" as const,
  clauses: [{ property: "name", operator: "eq" as const, value: "api_call" }],
};

test.provider(
  "create, update, archive, and restore a meter",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Polar.Meter("ApiCalls", {
          name: "Alchemy API calls",
          filter: apiCalls,
          aggregation: { func: "count" },
          metadata: { team: "billing" },
        }),
      );
      expect(created.name).toEqual("Alchemy API calls");
      expect(created.aggregation).toEqual({ func: "count" });
      expect(created.unit).toEqual("scalar");
      expect(created.metadata).toEqual({ team: "billing" });

      const fetched = yield* metersGet({ id: created.id });
      expect(fetched.metadata[Polar.alchemyMetadataKeys.id]).toEqual("ApiCalls");
      expect(fetched.metadata.team).toEqual("billing");

      // An unchanged redeploy plans no update.
      const plan = yield* stack.plan(
        Polar.Meter("ApiCalls", {
          name: "Alchemy API calls",
          filter: apiCalls,
          aggregation: { func: "count" },
          metadata: { team: "billing" },
        }),
      );
      expect(plan.resources.ApiCalls?.action).toEqual("noop");

      const updated = yield* stack.deploy(
        Polar.Meter("ApiCalls", {
          name: "Alchemy API tokens",
          filter: {
            conjunction: "or",
            clauses: [
              { property: "name", operator: "eq", value: "api_call" },
              { property: "name", operator: "eq", value: "api_batch" },
            ],
          },
          aggregation: { func: "sum", property: "tokens" },
          unit: "custom",
          customLabel: "kTok",
          customMultiplier: 1000,
          metadata: { team: "platform" },
        }),
      );
      expect(updated.id).toEqual(created.id);
      const refetched = yield* metersGet({ id: created.id });
      expect(refetched.name).toEqual("Alchemy API tokens");
      expect(refetched.aggregation).toEqual({ func: "sum", property: "tokens" });
      expect(refetched.filter.conjunction).toEqual("or");
      expect(refetched.filter.clauses).toHaveLength(2);
      expect(refetched.unit).toEqual("custom");
      expect(refetched.custom_label).toEqual("kTok");
      expect(refetched.metadata.team).toEqual("platform");

      const provider = yield* Provider.findProvider(Polar.Meter);
      const listed = yield* provider.list();
      expect(listed.map((meter) => meter.id)).toContain(created.id);

      yield* stack.destroy();
      const archived = yield* metersGet({ id: created.id });
      expect(archived.archived_at).not.toBeNull();
      expect((yield* provider.list()).map((meter) => meter.id)).not.toContain(created.id);

      // Deploying the same logical id again restores the archived meter.
      const restored = yield* stack.deploy(
        Polar.Meter("ApiCalls", {
          filter: apiCalls,
          aggregation: { func: "count" },
        }),
      );
      expect(restored.id).toEqual(created.id);
      expect((yield* metersGet({ id: created.id })).archived_at).toBeNull();

      yield* stack.destroy();
      expect((yield* metersGet({ id: created.id })).archived_at).not.toBeNull();
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);

test.provider(
  "lookup finds a meter by id and by external id",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const externalId = `alchemy-lookup-${stack.stage}`;
      const meter = yield* stack.deploy(
        Polar.Meter("LookupMeter", {
          filter: apiCalls,
          aggregation: { func: "max", property: "bytes" },
          externalId,
        }),
      );
      expect(meter.externalId).toEqual(externalId);

      const provider = yield* Provider.findProvider(Polar.Meter);
      const byId = yield* provider.lookup!({ id: meter.id });
      expect(byId?.id).toEqual(meter.id);
      const byExternal = yield* provider.lookup!({ externalId });
      expect(byExternal?.id).toEqual(meter.id);
      expect(byExternal?.aggregation).toEqual({ func: "max", property: "bytes" });

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
