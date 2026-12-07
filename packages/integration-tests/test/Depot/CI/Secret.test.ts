import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/ci-secrets";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "rotate a CI secret without exposing it through resource outputs",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (variantName: string, value: string) =>
        stack.deploy(
          Depot.CI.Secret("Secret", {
            name: "ALCHEMY_DEPOT_TEST_SECRET",
            variantName,
            value: Redacted.make(value),
          }),
        );
      const created = yield* deploy("test", "test-value");
      const rotated = yield* deploy("renamed", "rotated-test-value");
      expect(rotated.id).toBe(created.id);
      expect(rotated).not.toHaveProperty("value");
      const current = yield* Api.getSecretVariant({ id: created.id });
      expect(current.variant?.name).toBe("renamed");

      yield* stack.destroy();
      const missing = yield* Api.getSecretVariant({ id: created.id }).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { timeout: 90_000 },
);
