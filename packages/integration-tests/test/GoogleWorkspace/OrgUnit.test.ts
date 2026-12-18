import * as GoogleWorkspace from "@alchemy.run/google-workspace";
import { delegated } from "@alchemy.run/google-workspace";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import * as Effect from "effect/Effect";
import { customer, logLevel, runLifecycle, waitUntilOrgUnitGone } from "./common.ts";

const { test } = Test.make({ providers: GoogleWorkspace.providers() });

test.provider.skipIf(!runLifecycle)(
  "create a unit with a child, rename and move it, and delete both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const parentName = `alchemy-${stack.stage}`;

      const program = (childName: string, nested: boolean) =>
        Effect.gen(function* () {
          const parent = yield* GoogleWorkspace.OrgUnit("Parent", {
            name: parentName,
            description: "created by alchemy",
          });
          const child = yield* GoogleWorkspace.OrgUnit("Child", {
            name: childName,
            parentOrgUnitPath: nested ? parent.orgUnitPath : "/",
          });
          return { parent, child };
        });

      const created = yield* stack.deploy(program("interns", true));
      expect(created.parent.orgUnitPath).toEqual(`/${parentName}`);
      expect(created.child.orgUnitPath).toEqual(`/${parentName}/interns`);
      expect(created.child.parentOrgUnitId).toEqual(created.parent.orgUnitId);

      const moved = yield* stack.deploy(program(`alchemy-apprentices-${stack.stage}`, false));
      expect(moved.child.orgUnitId).toEqual(created.child.orgUnitId);
      expect(moved.child.orgUnitPath).toEqual(`/alchemy-apprentices-${stack.stage}`);

      const fetched = yield* directory
        .getOrgunits({ customerId: customer, orgUnitPath: created.child.orgUnitId })
        .pipe(delegated("orgUnit"));
      expect(fetched.parentOrgUnitPath).toEqual("/");

      yield* stack.destroy();

      expect(yield* waitUntilOrgUnitGone(created.child.orgUnitId)).toEqual("gone");
      expect(yield* waitUntilOrgUnitGone(created.parent.orgUnitId)).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:google-workspace", "live"], timeout: 120_000 },
);
