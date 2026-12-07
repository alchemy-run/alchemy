import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as roles from "@distilled.cloud/daytona/v2/roles";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (orgId: string) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.Organization.test")(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// Creating organizations is a plan entitlement. Set DAYTONA_TEST_ORGANIZATIONS=1
// on an entitled plan to run the lifecycle; otherwise the probe below pins the
// typed rejection.
const createOrgs = !!process.env.DAYTONA_TEST_ORGANIZATIONS;

test.provider.skipIf(!createOrgs)(
  "create a v2 organization with a custom role, destroy both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const org = yield* DaytonaV2.Organization("TestOrg", {
            previewWarningDisabled: true,
          });
          const role = yield* DaytonaV2.OrganizationRole("SandboxReader", {
            organization: org,
            description: "Read-only sandbox role",
            organizationPermissions: [],
            projectPermissions: ["read:sandboxes"],
          });
          return { org, role };
        }),
      );
      expect(created.role.projectPermissions).toEqual(["read:sandboxes"]);
      const observed = yield* find(created.org.orgId);
      expect(observed?.id).toBe(created.org.orgId);
      expect(observed?.name).toBe(created.org.name);
      expect(observed?.preview_warning_disabled).toBe(true);

      yield* stack.destroy();
      expect(yield* find(created.org.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(createOrgs)(
  "a plan without organization creation rejects one with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(DaytonaV2.Organization("TestOrg", { previewWarningDisabled: true }))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(organizations.EntitlementRequired);
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// Custom roles are a plan entitlement (`custom_roles`). The role lifecycle runs
// in the gated test above; without the entitlement this pins the typed rejection
// in the session's own organization.
test.provider.skipIf(!!process.env.DAYTONA_TEST_CUSTOM_ROLES)(
  "a plan without custom roles rejects an organization role with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(
          DaytonaV2.OrganizationRole("Reader", {
            description: "Read-only sandbox role",
            organizationPermissions: [],
            projectPermissions: ["read:sandboxes"],
          }),
        )
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(roles.EntitlementRequired);
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
