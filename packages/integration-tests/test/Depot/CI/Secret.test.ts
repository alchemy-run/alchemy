import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/ci-secrets";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "rotate a CI secret and replace it when changing or adopting its audience",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `ALCHEMY_DEPOT_SECRET_${stack.stage.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
      const secret = (variantName: string, value: string, attributes?: Api.Attribute[]) =>
        Depot.CI.Secret("Secret", {
          name,
          variantName,
          value: Redacted.make(value),
          attributes,
        });
      const deploy = (variantName: string, value: string, attributes?: Api.Attribute[]) =>
        stack.deploy(secret(variantName, value, attributes));
      const attributes = [{ key: "branch", value: "main" }];
      const created = yield* deploy("test", "test-value", attributes);
      const rotated = yield* deploy("renamed", "rotated-test-value", attributes);
      expect(rotated.id).toBe(created.id);
      expect(rotated).not.toHaveProperty("value");
      const current = yield* Api.getSecretVariant({ id: created.id });
      expect(current.variant?.name).toBe("renamed");

      const widened = yield* deploy("renamed", "new-audience-value");
      expect(widened.id).not.toBe(rotated.id);
      expect(widened.attributes).toEqual([]);
      const removed = yield* Api.getSecretVariant({ id: rotated.id }).pipe(Effect.flip);
      expect(removed._tag).toBe("DepotNotFound");

      const lateName = Effect.gen(function* () {
        const source = yield* Depot.Build.Project("NameSource", {});
        return yield* Depot.CI.Secret("Secret", {
          name: Output.map(source.projectId, () => name),
          variantName: "renamed",
          value: Redacted.make("new-audience-value"),
        });
      });
      const refused = yield* stack.deploy(lateName).pipe(Effect.flip);
      expect(refused._tag).toBe("DepotProviderConflict");
      expect((yield* stack.deploy(lateName)).id).toBe(widened.id);

      const foreign = yield* Api.createSecretVariant({
        secretName: name,
        variantName: "foreign",
        value: Redacted.make("external-fixture"),
        attributes,
      });
      const foreignId = foreign.variant?.id;
      expect(foreignId).toBeDefined();
      yield* Effect.gen(function* () {
        const replaceWithForeign = (selectors: Api.Attribute[]) =>
          Effect.gen(function* () {
            yield* Depot.Build.Project("NameSource", {});
            return yield* secret("foreign", "rotated-foreign-value", selectors).pipe(adopt(true));
          });
        const incompatible = yield* stack
          .deploy(replaceWithForeign([{ key: "branch", value: "staging" }]))
          .pipe(Effect.flip);
        expect(incompatible).toMatchObject({
          _tag: "DepotProviderConflict",
          message: expect.stringContaining("uses different selectors"),
        });
        expect((yield* stack.deploy(lateName.pipe(adopt(true)))).id).toBe(widened.id);

        const adopted = yield* stack.deploy(replaceWithForeign(attributes));
        expect(adopted.id).toBe(foreignId);
        const missing = yield* Api.getSecretVariant({ id: widened.id }).pipe(Effect.flip);
        expect(missing._tag).toBe("DepotNotFound");
        yield* stack.destroy();
      }).pipe(
        Effect.ensuring(Api.deleteSecretVariant({ variantId: foreignId }).pipe(Effect.ignore)),
      );

      const seeded = yield* Api.createSecretVariant({
        secretName: name,
        variantName: "adopted",
        value: Redacted.make("external-fixture"),
        attributes,
      });
      const originalId = seeded.variant?.id;
      expect(originalId).toBeDefined();
      yield* Effect.gen(function* () {
        const replaced = yield* stack.deploy(secret("adopted", "adopted-value").pipe(adopt(true)));
        expect(replaced.id).not.toBe(originalId);
        expect(replaced.attributes).toEqual([]);
        const removed = yield* Api.getSecretVariant({ id: originalId! }).pipe(Effect.flip);
        expect(removed._tag).toBe("DepotNotFound");
        yield* stack.destroy();
      }).pipe(
        Effect.ensuring(Api.deleteSecretVariant({ variantId: originalId }).pipe(Effect.ignore)),
      );
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
