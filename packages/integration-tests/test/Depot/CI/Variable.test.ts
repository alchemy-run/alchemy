import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/ci-variables";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "update a variable in place and refuse a replacement with conflicting selectors",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `ALCHEMY_DEPOT_VARIABLE_${stack.stage.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
      const deploy = (variantName: string, value: string) =>
        stack.deploy(
          Depot.CI.Variable("Variable", {
            name,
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
      const attributes = [{ key: "branch", value: "staging" }];
      const foreign = yield* Api.createVariableVariant({
        variableName: name,
        variantName: "foreign",
        value: "foreign-fixture",
        attributes,
      });
      expect(foreign.variant?.id).toBeDefined();
      yield* Effect.gen(function* () {
        const refused = yield* stack
          .deploy(
            Effect.gen(function* () {
              const project = yield* Depot.Build.Project("NameSource", {});
              return yield* Depot.CI.Variable("Variable", {
                name: Output.map(project.projectId, () => name),
                variantName: "candidate",
                value: "candidate-fixture",
                attributes,
              });
            }),
          )
          .pipe(Effect.flip);
        expect(refused._tag).toBe("OwnedBySomeoneElse");
        const managed = yield* Api.getVariableVariant({ id: updated.id });
        const retained = yield* Api.getVariableVariant({ id: foreign.variant?.id });
        expect(managed.variant?.value).toBe("updated");
        expect(retained.variant?.value).toBe("foreign-fixture");
      }).pipe(
        Effect.ensuring(
          Api.deleteVariableVariant({ variantId: foreign.variant?.id }).pipe(Effect.ignore),
        ),
      );
      const moved = yield* stack.deploy(
        Depot.CI.Variable("Variable", {
          name,
          variantName: "renamed",
          value: "staging-only",
          attributes,
        }),
      );
      expect(moved.id).not.toBe(updated.id);
      const { variant: restricted } = yield* Api.getVariableVariant({ id: moved.id });
      expect(restricted?.attributes).toEqual(attributes);
      expect(restricted?.value).toBe("staging-only");
      const previous = yield* Api.getVariableVariant({ id: created.id }).pipe(Effect.flip);
      expect(previous._tag).toBe("DepotNotFound");

      yield* stack.destroy();
      const missing = yield* Api.getVariableVariant({ id: moved.id }).pipe(Effect.flip);
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
