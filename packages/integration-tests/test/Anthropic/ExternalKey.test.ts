import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// Customer-managed keys are a plan feature. The key is never used by this
// case, so it need not exist: registering one stores where it is.
test.provider.skipIf(!process.env.ANTHROPIC_TEST_EXTERNAL_KEYS)(
  "register an external key, rename it, point it at another key, and remove it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: { name?: string; keyId: string }) =>
        Effect.gen(function* () {
          return yield* Anthropic.ExternalKey("DataKey", {
            name: props.name,
            provider: {
              type: "aws",
              kmsArn: `arn:aws:kms:us-east-1:123456789012:key/${props.keyId}`,
            },
          });
        });

      const first = "1234abcd-12ab-34cd-56ef-1234567890ab";
      const key = yield* stack.deploy(program({ keyId: first }));
      expect(key.providerType).toBe("aws");
      const read = organizations
        .getExternalKey({ external_key_id: key.externalKeyId })
        .pipe(Anthropic.asAdmin);
      expect((yield* read).display_name).toBe(key.name);

      const plan = yield* stack.plan(program({ keyId: first }));
      expect(plan.resources.DataKey?.action).toBe("noop");

      const changed = yield* stack.deploy(
        program({ name: `${stack.stage}-data-key`, keyId: "9876fedc-12ab-34cd-56ef-1234567890ab" }),
      );
      expect(changed.externalKeyId).toBe(key.externalKeyId);
      const observed = yield* read;
      expect(observed.display_name).toBe(`${stack.stage}-data-key`);
      expect(JSON.stringify(observed.provider_config)).toContain("9876fedc");

      yield* stack.destroy();
      const gone = yield* read.pipe(
        Effect.as("there"),
        Effect.catchTag("NotFound", () => Effect.succeed("gone")),
      );
      expect(gone).toBe("gone");
    }),
  { tags, timeout: 120_000 },
);

// Customer-managed keys are a feature this organization does not have: the
// whole list answers `NotFound`.
test.provider.skipIf(!!process.env.ANTHROPIC_TEST_EXTERNAL_KEYS)(
  "an organization without external keys is answered NotFound",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listExternalKeys({}).pipe(
        Effect.as("listed"),
        Effect.catchTag("NotFound", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("NotFound");
    }),
  { tags, timeout: 60_000 },
);
