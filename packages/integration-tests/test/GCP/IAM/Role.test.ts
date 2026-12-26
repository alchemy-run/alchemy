import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as iam from "@distilled.cloud/gcp/iam_v1";
import { adopt } from "alchemy/AdoptPolicy";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { expectFound } from "../lookup.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const roleIdFor = (stage: string, suffix: string) =>
  `alchemy_${stage.replace(/[^a-zA-Z0-9_]/g, "_")}_${suffix}`.slice(0, 64);

test.provider(
  "creates, updates, deletes, and undeletes a project custom IAM role",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const roleId = roleIdFor(stack.stage, "custom_role");
      const program = (options: {
        title: string;
        description?: string;
        permissions: string[];
        stage?: GCP.IAM.RoleStage;
      }) =>
        GCP.IAM.Role("CustomReader", {
          roleId,
          ...options,
        });

      const created = yield* stack.deploy(
        program({
          title: "Alchemy test reader",
          description: "Initial description",
          permissions: ["storage.buckets.list", "storage.buckets.get"],
        }),
      );
      yield* expectFound(GCP.IAM.Role.lookup({ roleId }), created);

      expect(created.roleId).toEqual(roleId);
      expect(created.name).toEqual(`projects/${created.project}/roles/${roleId}`);
      expect(created.title).toEqual("Alchemy test reader");
      expect(created.description).toEqual("Initial description");
      expect(created.permissions).toEqual(["storage.buckets.get", "storage.buckets.list"]);
      expect(created.stage).toEqual("GA");

      const live = yield* iam.getProjectsRoles({ name: created.name });
      expect(live.deleted).not.toEqual(true);
      expect(live.title).toEqual("Alchemy test reader");
      expect(live.includedPermissions?.sort()).toEqual([
        "storage.buckets.get",
        "storage.buckets.list",
      ]);

      // Permissions are a set: reordering them plans no change.
      const noopPlan = yield* stack.plan(
        program({
          title: "Alchemy test reader",
          description: "Initial description",
          permissions: ["storage.buckets.get", "storage.buckets.list"],
        }),
      );
      expect(noopPlan.resources.CustomReader?.action).toBe("noop");

      const updated = yield* stack.deploy(
        program({
          title: "Alchemy test reader v2",
          description: "Updated description",
          permissions: [
            "storage.buckets.get",
            "storage.buckets.list",
            "storage.buckets.getIamPolicy",
          ],
          stage: "BETA",
        }),
      );
      expect(updated.name).toEqual(created.name);
      expect(updated.title).toEqual("Alchemy test reader v2");
      expect(updated.description).toEqual("Updated description");
      expect(updated.permissions).toEqual([
        "storage.buckets.get",
        "storage.buckets.getIamPolicy",
        "storage.buckets.list",
      ]);
      expect(updated.stage).toEqual("BETA");

      yield* stack.destroy();

      const deleted = yield* iam
        .getProjectsRoles({ name: created.name })
        .pipe(Effect.catchTag("RoleNotFound", () => Effect.undefined));
      expect(deleted === undefined || deleted.deleted === true).toBe(true);

      // Recreating with the same roleId within the 37-day retention window
      // undeletes and updates the role in place instead of failing.
      const restored = yield* stack.deploy(
        program({
          title: "Alchemy test reader restored",
          permissions: ["storage.buckets.get"],
        }),
      );
      expect(restored.name).toEqual(created.name);
      expect(restored.title).toEqual("Alchemy test reader restored");
      expect(restored.permissions).toEqual(["storage.buckets.get"]);

      // A role already deleted out of band (or by an earlier destroy whose
      // state write failed) still destroys cleanly.
      yield* iam.deleteProjectsRoles({ name: restored.name });
      yield* stack.destroy();
      const gone = yield* iam.getProjectsRoles({ name: restored.name });
      expect(gone.deleted).toBe(true);
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 180_000 },
);

test.provider(
  "refuses to take over an existing custom role without adopt(true)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { project } = yield* GcpEnvironment.current;
      const roleId = roleIdFor(stack.stage, "foreign_role");
      const name = `projects/${project}/roles/${roleId}`;

      const existing = yield* iam
        .getProjectsRoles({ name })
        .pipe(Effect.catchTag("RoleNotFound", () => Effect.undefined));
      if (existing === undefined) {
        yield* iam.createProjectsRoles({
          parent: `projects/${project}`,
          roleId,
          role: {
            title: "Foreign role",
            description: "Created outside Alchemy",
            includedPermissions: ["storage.buckets.get"],
            stage: "GA",
          },
        });
      } else if (existing.deleted === true) {
        yield* iam.undeleteProjectsRoles({ name });
        yield* iam.patchProjectsRoles({
          name,
          updateMask: "title,description,includedPermissions,stage",
          title: "Foreign role",
          description: "Created outside Alchemy",
          includedPermissions: ["storage.buckets.get"],
          stage: "GA",
        });
      }

      const declaration = GCP.IAM.Role("ForeignRole", {
        roleId,
        title: "Adopted role",
        permissions: ["storage.buckets.get", "storage.buckets.list"],
      });

      const failed = yield* stack.deploy(declaration).pipe(Effect.exit);
      expect(failed._tag).toBe("Failure");
      if (failed._tag === "Failure") {
        expect(Cause.pretty(failed.cause)).toContain("OwnedBySomeoneElse");
      }

      const adopted = yield* stack.deploy(declaration.pipe(adopt(true)));
      expect(adopted.name).toEqual(name);
      expect(adopted.title).toEqual("Adopted role");
      expect(adopted.permissions).toEqual(["storage.buckets.get", "storage.buckets.list"]);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 180_000 },
);
