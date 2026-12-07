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
      const deploy = (variantName: string, value: string) =>
        stack.deploy(
          Depot.CI.Variable("Variable", {
            name: `ALCHEMY_DEPOT_VARIABLE_${stack.stage.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
            variantName,
            value,
          }),
        );
      const created = yield* deploy("test", "initial");
      const updated = yield* deploy("renamed", "updated");
      expect(updated.id).toBe(created.id);
      const { variant } = yield* Api.getVariableVariant({ id: created.id });
      expect(variant?.name).toBe("renamed");
      expect(variant?.value).toBe("updated");
      yield* stack.destroy();
      const missing = yield* Api.getVariableVariant({ id: created.id }).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
