import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as roles from "@distilled.cloud/daytona/v2/roles";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createOrgs } from "./fixtures/orgs.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.Organization.test");

const find = (orgId: string) =>
  cp(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

const findRole = (orgId: string, roleId: string) =>
  cp(
    roles
      .getOrganizationRole({ org_id: orgId, role_id: roleId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

/**
 * Organizations whose name starts with the one alchemy generates for `id` in
 * `stack` (`<stack>-<id>-<stage>-`, truncated to fit 64 characters with its
 * suffix). The test stack's name is unique per test, so this finds an
 * organization a failed deploy created before it recorded its ID.
 */
const generatedOrgs = (stack: { readonly name: string; readonly stage: string }, id: string) =>
  Effect.gen(function* () {
    const full = `${stack.name}-${id}-${stack.stage}-`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    // Past 64 characters the engine keeps 40 of the prefix, then a hash and the suffix.
    const prefix = full.length + 16 > 64 ? full.slice(0, 40) : full;
    const all = yield* cp(organizations.listOrgs.items({}).pipe(Stream.runCollect));
    return Array.from(all)
      .filter((o) => o.name.startsWith(prefix))
      .map((o) => o.id);
  });

/** A deterministic organization name, unique per stage (max 64 chars). */
const orgName = (stage: string, what: string) =>
  `alchemy-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${what}`.slice(0, 64);

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
// Creating an organization needs no entitlement; its plan-gated settings do.
test.provider.skipIf(!createOrgs)(
  "create a v2 organization, rename it and change its sandbox timeout cap in place, destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.Organization("TestOrg", { maxSandboxTimeout: "4 hours" }),
      );
      expect(created.personal).toBe(false);
      expect(created.maxSandboxTimeoutSeconds).toBe(4 * 3600);
      const observed = yield* find(created.orgId);
      expect(observed?.name).toBe(created.name);
      expect(observed?.max_sandbox_timeout_seconds).toBe(4 * 3600);

      const name = orgName(stack.stage, "org");
      const updated = yield* stack.deploy(
        DaytonaV2.Organization("TestOrg", { name, maxSandboxTimeout: "2 hours" }),
      );
      expect(updated.orgId).toBe(created.orgId);
      const after = yield* find(created.orgId);
      expect(after?.name).toBe(name);
      expect(after?.max_sandbox_timeout_seconds).toBe(2 * 3600);

      yield* stack.destroy();
      expect(yield* find(created.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// Disabling the preview warning page is a plan entitlement
// (`preview_warning_opt_out`). Set DAYTONA_TEST_PREVIEW_WARNING_OPT_OUT=1 on an
// entitled plan to run the toggle; otherwise the probe pins the typed rejection.
const previewOptOut = !!process.env.DAYTONA_TEST_PREVIEW_WARNING_OPT_OUT;

test.provider.skipIf(!previewOptOut || !createOrgs)(
  "disable and re-enable an organization's preview warning page in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const off = yield* stack.deploy(
        DaytonaV2.Organization("PreviewOrg", { previewWarningDisabled: true }),
      );
      expect((yield* find(off.orgId))?.preview_warning_disabled).toBe(true);
      const on = yield* stack.deploy(
        DaytonaV2.Organization("PreviewOrg", { previewWarningDisabled: false }),
      );
      expect(on.orgId).toBe(off.orgId);
      expect((yield* find(on.orgId))?.preview_warning_disabled).toBe(false);
      yield* stack.destroy();
      expect(yield* find(off.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(previewOptOut || !createOrgs)(
  "a plan without the preview warning opt-out rejects it with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(DaytonaV2.Organization("PreviewOrg", { previewWarningDisabled: true }))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(organizations.EntitlementRequired);
      expect(refused).toMatchObject({ entitlement: "preview_warning_opt_out" });
      // The organization itself was created before the setting was refused,
      // and destroy deletes it.
      const created = yield* generatedOrgs(stack, "PreviewOrg");
      expect(created).toHaveLength(1);
      yield* stack.destroy();
      expect(yield* find(created[0]!)).toBeUndefined();
      expect(yield* generatedOrgs(stack, "PreviewOrg")).toEqual([]);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// Custom roles are a plan entitlement (`custom_roles`). Set
// DAYTONA_TEST_CUSTOM_ROLES=1 on an entitled plan to run the lifecycle in the
// session's own organization; otherwise the probe pins the typed rejection.
const customRoles = !!process.env.DAYTONA_TEST_CUSTOM_ROLES;

const role = (description: string, projectPermissions: string[]) =>
  DaytonaV2.OrganizationRole("SandboxReader", {
    description,
    organizationPermissions: [],
    projectPermissions,
  });

test.provider.skipIf(!customRoles)(
  "create a custom organization role, update its permissions in place, destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(role("Read-only sandbox role", ["read:sandboxes"]));
      expect(created.kind).toBe("custom");
      expect(created.projectPermissions).toEqual(["read:sandboxes"]);
      expect((yield* findRole(created.orgId, created.roleId))?.description).toBe(
        "Read-only sandbox role",
      );

      const updated = yield* stack.deploy(
        role("Sandbox operator", ["read:sandboxes", "write:sandboxes"]),
      );
      expect(updated.roleId).toBe(created.roleId);
      const observed = yield* findRole(created.orgId, created.roleId);
      expect(observed?.description).toBe("Sandbox operator");
      expect([...(observed?.project_permissions ?? [])].sort()).toEqual([
        "read:sandboxes",
        "write:sandboxes",
      ]);

      yield* stack.destroy();
      expect(yield* findRole(created.orgId, created.roleId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(customRoles)(
  "a plan without custom roles rejects an organization role with EntitlementRequired",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(role("Read-only sandbox role", ["read:sandboxes"]))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(roles.EntitlementRequired);
      expect(refused).toMatchObject({ entitlement: "custom_roles" });
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
