import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { customFieldsGet, productsGet } from "@distilled.cloud/polar";
import * as Effect from "effect/Effect";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:custom-field", "live"];

const isGone = (id: string) =>
  customFieldsGet({ id }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "text field attached to a product, updated, then replaced by a select",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // Slugs are unique in the organization.
      const slug = `alchemy_${stack.stage.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`.slice(0, 60);

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const field = yield* Polar.CustomField("Company", {
            type: "text",
            slug,
            name: "Company",
            form: { formPlaceholder: "Acme Inc." },
            maxLength: 100,
          });
          const product = yield* Polar.Product("FieldProduct", {
            prices: [{ amountType: "fixed", priceAmount: 1000 }],
            attachedCustomFields: [{ customFieldId: field.id, required: true }],
          });
          return { field, product };
        }),
      );
      expect(first.field.type).toEqual("text");
      expect(first.field.properties).toMatchObject({
        form_placeholder: "Acme Inc.",
        max_length: 100,
      });
      const product = yield* productsGet({ id: first.product.id });
      expect(product.attached_custom_fields.map((field) => field.custom_field_id)).toEqual([
        first.field.id,
      ]);

      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const field = yield* Polar.CustomField("Company", {
            type: "text",
            slug,
            name: "Company",
            form: { formPlaceholder: "Acme Inc." },
            maxLength: 100,
          });
          yield* Polar.Product("FieldProduct", {
            prices: [{ amountType: "fixed", priceAmount: 1000 }],
            attachedCustomFields: [{ customFieldId: field.id, required: true }],
          });
        }),
      );
      expect(plan.resources.Company?.action).toEqual("noop");
      expect(plan.resources.FieldProduct?.action).toEqual("noop");

      const renamed = yield* stack.deploy(
        Polar.CustomField("Company", {
          type: "text",
          slug,
          name: "Company name",
          textarea: true,
        }),
      );
      expect(renamed.id).toEqual(first.field.id);
      const fetched = yield* customFieldsGet({ id: first.field.id });
      expect(fetched.name).toEqual("Company name");
      expect((fetched.properties as { textarea?: boolean }).textarea).toEqual(true);

      const replaced = yield* stack.deploy(
        Polar.CustomField("Company", {
          type: "select",
          slug: `${slug}_size`.slice(0, 64),
          name: "Team size",
          options: [
            { value: "small", label: "1–10" },
            { value: "large", label: "11+" },
          ],
        }),
      );
      expect(replaced.id).not.toEqual(first.field.id);
      expect(replaced.type).toEqual("select");
      expect(yield* isGone(first.field.id)).toEqual(true);

      yield* stack.destroy();
      expect(yield* isGone(replaced.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
