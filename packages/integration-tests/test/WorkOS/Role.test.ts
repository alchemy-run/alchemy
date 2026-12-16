import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as workos from "@distilled.cloud/workos/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)("Role", { tags: ["provider:workos", "live"] }, () => {
  test.provider(
    "creates, updates permissions, looks up, and refuses destroy (no delete endpoint)",
    (stack) =>
      Effect.gen(function* () {
        // A previous run's role cannot be deleted (the API has no delete
        // endpoint for environment roles), so the starting destroy may
        // legitimately fail with WorkOS.Conflict; the deterministic slug
        // below means re-runs reconcile the same role.
        yield* stack.destroy().pipe(Effect.ignore);

        const stage = stack.stage;
        const permissionSlug = `alchemy-test-${stage}-role-read`;
        const roleSlug = `alchemy-test-${stage}-role`;
        const provider = yield* Provider.findProvider(WorkOS.Role);

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            yield* WorkOS.Permission("RoleRead", {
              slug: permissionSlug,
              name: "Alchemy test role read",
            });
            const role = yield* WorkOS.Role("Editor", {
              slug: roleSlug,
              name: "Alchemy test editor",
              permissions: [permissionSlug],
            });
            return role;
          }),
        );
        expect([...deployed.permissions]).toEqual([permissionSlug]);

        const found = yield* provider.lookup!({ slug: roleSlug });
        expect(found?.id).toBe(deployed.id);

        const updated = yield* stack.deploy(
          Effect.gen(function* () {
            yield* WorkOS.Permission("RoleRead", {
              slug: permissionSlug,
              name: "Alchemy test role read",
            });
            return yield* WorkOS.Role("Editor", {
              slug: roleSlug,
              name: "Alchemy test editor v2",
              permissions: [],
            });
          }),
        );
        expect(updated.id).toBe(deployed.id);
        expect(updated.name).toBe("Alchemy test editor v2");
        expect([...updated.permissions]).toEqual([]);

        // Destroy must refuse: WorkOS has no delete endpoint for roles.
        const error = yield* stack.destroy().pipe(Effect.flip);
        expect(error._tag).toBe("WorkOS.Conflict");

        // The role persists (deterministic slug, reconciled next run);
        // remove the permission out-of-band so the test env stays clean.
        yield* workos.DeleteAuthorizationPermissionsController({ slug: permissionSlug }).pipe(
          Effect.catchTag("NotFound", () => Effect.void),
          Effect.ignore,
        );
      }).pipe(logLevel),
    { tags: ["provider:workos", "provider:workos:role", "live"], timeout: 120_000 },
  );
});
