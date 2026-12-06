import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/ci-variables";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "update a variable variant in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (value: string) =>
        stack.deploy(
          Depot.CI.Variable("Variable", {
            name: "ALCHEMY_DEPOT_TEST_VARIABLE",
            variantName: "test",
            value,
          }),
        );
      const created = yield* deploy("initial");
      const updated = yield* deploy("updated");
      expect(updated.id).toBe(created.id);
      const { variant } = yield* Api.getVariableVariant({ id: created.id });
      expect(variant?.value).toBe("updated");
      yield* stack.destroy();
      const missing = yield* Api.getVariableVariant({ id: created.id }).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { timeout: 90_000 },
);
