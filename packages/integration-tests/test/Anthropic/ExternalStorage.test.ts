import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as betaOrganizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];
const anthropicBeta = ["efs-2026-10-01"];

const getStorage = (externalStorageId: string) =>
  betaOrganizations
    .getExternalStorage({ external_storage_id: externalStorageId, anthropicBeta })
    .pipe(Anthropic.asAdmin);

// External storage is enabled per organization by Anthropic. One without
// it can list (nothing) and is refused on create, with a typed error.
const approved = !!process.env.ANTHROPIC_TEST_EXTERNAL_STORAGE;

test.provider.skipIf(approved)(
  "an organization not approved for external storage is refused with the typed error",
  () =>
    Effect.gen(function* () {
      const listed = yield* betaOrganizations
        .listExternalStorage({ anthropicBeta })
        .pipe(Anthropic.asAdmin);
      expect(listed.data).toEqual([]);
      const refused = yield* betaOrganizations
        .createExternalStorage({
          display_name: "alchemy-probe",
          provider_config: {
            type: "aws",
            account_id: "123456789012",
            bucket_name: "alchemy-probe",
            region: "us-east-1",
          },
          anthropicBeta,
        })
        .pipe(
          Effect.map((created) => `created ${created.id}`),
          Effect.catchTag("ExternalStorageNotApproved", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
      expect(refused).toBe("ExternalStorageNotApproved");
    }),
  { tags, timeout: 60_000 },
);

// The bucket is never activated, so it need not exist: a registration is
// saved as `pending_configuration` and only verified when activated.
test.provider.skipIf(!approved)(
  "register a bucket, rename the registration, replace it for another bucket, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: { name?: string; bucketName: string }) =>
        Effect.gen(function* () {
          return yield* Anthropic.ExternalStorage("Files", {
            name: props.name,
            provider: {
              type: "aws",
              accountId: "123456789012",
              bucketName: props.bucketName,
              region: "us-east-1",
            },
            activate: false,
          });
        });

      const first = `alchemy-${stack.stage}-files`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      const storage = yield* stack.deploy(program({ bucketName: first }));
      expect(storage.status).toBe("pending_configuration");
      expect(storage.provider.bucketName).toBe(first);
      const created = yield* getStorage(storage.externalStorageId);
      expect(created.display_name).toBe(storage.name);
      expect(created.provider_config.type).toBe("aws");

      const plan = yield* stack.plan(program({ bucketName: first }));
      expect(plan.resources.Files?.action).toBe("noop");

      // A new name updates the same registration in place.
      const renamed = yield* stack.deploy(
        program({ name: `${stack.stage}-files`, bucketName: first }),
      );
      expect(renamed.externalStorageId).toBe(storage.externalStorageId);
      expect((yield* getStorage(storage.externalStorageId)).display_name).toBe(
        `${stack.stage}-files`,
      );

      // A registration cannot be pointed at another bucket: it is replaced.
      const replaced = yield* stack.deploy(
        program({ name: `${stack.stage}-files`, bucketName: `${first}-2` }),
      );
      expect(replaced.externalStorageId).not.toBe(storage.externalStorageId);
      const old = yield* getStorage(storage.externalStorageId).pipe(
        Effect.as("there"),
        Effect.catchTag("NotFound", () => Effect.succeed("gone")),
      );
      expect(old).toBe("gone");

      yield* stack.destroy();
      const gone = yield* getStorage(replaced.externalStorageId).pipe(
        Effect.as("there"),
        Effect.catchTag("NotFound", () => Effect.succeed("gone")),
      );
      expect(gone).toBe("gone");
    }),
  { tags, timeout: 120_000 },
);

// Customer-managed keys and Claude Code managed settings are features this
// organization does not have. Each answers `NotFound`, which the providers
// read as "nothing there".
test.provider(
  "an organization without external keys or managed settings is answered NotFound",
  () =>
    Effect.gen(function* () {
      const keys = yield* organizations.listExternalKeys({}).pipe(
        Effect.as("listed"),
        Effect.catchTag("NotFound", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(keys).toBe(process.env.ANTHROPIC_TEST_EXTERNAL_KEYS ? "listed" : "NotFound");
      const settings = yield* betaOrganizations
        .listClaudeCodeRbacGroupManagedSettings({
          anthropicBeta: ["ce-claude-code-managed-settings-2026-10-06"],
        })
        .pipe(
          Effect.as("listed"),
          Effect.catchTag("NotFound", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
      expect(settings).toBe(process.env.ANTHROPIC_TEST_MANAGED_SETTINGS ? "listed" : "NotFound");
    }),
  { tags, timeout: 60_000 },
);
