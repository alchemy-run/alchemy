import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// A custom OTel exporter is a plan entitlement (`custom_otel_config`). Set
// DAYTONA_TEST_CUSTOM_OTEL=1 on an entitled plan to run the lifecycle; otherwise
// the probe pins the typed rejection.
const customOtel = !!process.env.DAYTONA_TEST_CUSTOM_OTEL;

const otel = (endpoint: string) =>
  DaytonaV2.OrganizationOtelConfig("Otel", {
    endpoint,
    headers: { authorization: "Bearer alchemy-test" },
  });

test.provider.skipIf(!customOtel)(
  "set the organization OTel exporter, update its endpoint in place, clear it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const set = yield* stack.deploy(otel("https://otel.example.com/v1/traces"));
      expect(set.endpoint).toBe("https://otel.example.com/v1/traces");
      const updated = yield* stack.deploy(otel("https://otel.example.com/v2/traces"));
      expect(updated.endpoint).toBe("https://otel.example.com/v2/traces");
      yield* stack.destroy();
      const observed = yield* DaytonaV2.withControlPlaneAuth("DaytonaV2.Otel.test")(
        organizations.getOtelConfig({ org_id: set.orgId }),
      );
      expect(observed.endpoint ?? undefined).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(customOtel)(
  "a plan without custom OTel rejects the exporter with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(otel("https://otel.example.com/v1/traces"))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(organizations.EntitlementRequired);
      expect(refused).toMatchObject({ entitlement: "custom_otel_config" });
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
