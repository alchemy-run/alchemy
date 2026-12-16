import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as workos from "@distilled.cloud/workos/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "OrganizationRole",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, updates, looks up and deletes an organization role",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const stage = stack.stage;
          const organization = yield* workos.CreateOrganizationsController({
            name: `alchemy-test-${stage}`,
          });
          const organizationId = organization.id ?? "";
          expect(organizationId.length).toBeGreaterThan(0);

          yield* Effect.acquireUseRelease(
            Effect.void,
            () =>
              Effect.gen(function* () {
                const slug = `org-alchemy-test-${stage}`;
                const provider = yield* Provider.findProvider(WorkOS.OrganizationRole);

                const created = yield* stack.deploy(
                  WorkOS.OrganizationRole("BillingAdmin", {
                    organizationId,
                    slug,
                    name: "Alchemy test billing admin",
                  }),
                );
                expect(created.slug).toBe(slug);
                expect(created.organizationId).toBe(organizationId);

                const found = yield* provider.lookup!({ organizationId, slug });
                expect(found?.id).toBe(created.id);

                const updated = yield* stack.deploy(
                  WorkOS.OrganizationRole("BillingAdmin", {
                    organizationId,
                    slug,
                    name: "Alchemy test billing admin v2",
                    permissions: [],
                  }),
                );
                expect(updated.id).toBe(created.id);
                expect(updated.name).toBe("Alchemy test billing admin v2");

                yield* stack.destroy();

                expect(yield* provider.lookup!({ organizationId, slug })).toBeUndefined();
              }),
            () =>
              workos.DeleteOrganizationsControllerOrganization({ id: organizationId }).pipe(
                Effect.catchTag("NotFound", () => Effect.void),
                Effect.ignore,
              ),
          );
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:organization-role", "live"], timeout: 120_000 },
    );
  },
);
